use super::auth::{parse_git_credential_password, parse_github_remote, GitHubRepo};
use super::github::{
    find_failure_step, reuse_failure_step, summarize_workflow_runs, WorkflowJobsResponse,
    WorkflowRun,
};
use super::*;

fn sample_run(
    workflow_id: u64,
    name: &str,
    sha: &str,
    status: &str,
    conclusion: Option<&str>,
) -> WorkflowRun {
    WorkflowRun {
        id: Some(workflow_id),
        run_attempt: Some(1),
        workflow_id: Some(workflow_id),
        name: Some(name.to_owned()),
        head_sha: Some(sha.to_owned()),
        status: Some(status.to_owned()),
        conclusion: conclusion.map(str::to_owned),
        html_url: Some(format!("https://github.com/acme/app/actions/runs/{workflow_id}")),
        updated_at: Some("2026-12-18T07:00:00Z".to_owned()),
    }
}

#[test]
fn parses_github_https_and_ssh_remotes() {
    assert_eq!(
        parse_github_remote("https://github.com/octocat/hello-world.git"),
        Some(GitHubRepo {
            owner: "octocat".into(),
            name: "hello-world".into(),
        })
    );
    assert_eq!(
        parse_github_remote("https://user@github.com/octocat/my.repo/"),
        Some(GitHubRepo {
            owner: "octocat".into(),
            name: "my.repo".into(),
        })
    );
    assert_eq!(
        parse_github_remote("git@github.com:octocat/hello-world.git"),
        Some(GitHubRepo {
            owner: "octocat".into(),
            name: "hello-world".into(),
        })
    );
    assert_eq!(
        parse_github_remote("ssh://git@github.com:22/octocat/hello-world.git"),
        Some(GitHubRepo {
            owner: "octocat".into(),
            name: "hello-world".into(),
        })
    );
    assert_eq!(
        parse_github_remote("https://gitlab.com/octocat/hello-world.git"),
        None
    );
    assert_eq!(
        parse_github_remote("C:\\temp\\origin.git"),
        None
    );
    assert_eq!(
        parse_github_remote("https://github.com/octocat/hello-world/extra"),
        None
    );
}

#[test]
fn summarizes_running_failure_and_success_across_workflows() {
    assert_eq!(summarize_workflow_runs(&[]), None);

    // Running takes top priority even when another workflow failed on the same commit.
    let running = summarize_workflow_runs(&[
        sample_run(1, "Lint", "abc123", "completed", Some("failure")),
        sample_run(2, "Build", "abc123", "in_progress", None),
        sample_run(3, "Deploy", "abc123", "queued", None),
    ])
    .unwrap();
    assert_eq!(running.state, "running");
    assert_eq!(running.active_count, 2);
    assert_eq!(running.workflow_name, "Build");

    // On the latest commit, a failure in any workflow beats a success in another workflow.
    let failed = summarize_workflow_runs(&[
        sample_run(1, "Lint", "def456", "completed", Some("success")),
        sample_run(2, "Tests", "def456", "completed", Some("failure")),
        sample_run(2, "Tests", "old111", "completed", Some("success")),
    ])
    .unwrap();
    assert_eq!(failed.state, "failure");
    assert_eq!(failed.active_count, 0);
    assert_eq!(failed.workflow_name, "Tests");

    // A rerun that succeeded on the same workflow overrides its older failed attempt on the same SHA.
    let recovered = summarize_workflow_runs(&[
        sample_run(2, "Tests", "def456", "completed", Some("success")),
        sample_run(2, "Tests", "def456", "completed", Some("failure")),
    ])
    .unwrap();
    assert_eq!(recovered.state, "success");
    assert_eq!(recovered.workflow_name, "Tests");

    // Older failures on previous commits do not pollute a green latest commit.
    let green = summarize_workflow_runs(&[
        sample_run(1, "CI", "new999", "completed", Some("success")),
        sample_run(1, "CI", "old111", "completed", Some("failure")),
    ])
    .unwrap();
    assert_eq!(green.state, "success");
    assert_eq!(green.workflow_name, "CI");

    // Cancelled-only runs return None instead of a misleading dot.
    assert_eq!(
        summarize_workflow_runs(&[sample_run(
            1,
            "CI",
            "new999",
            "completed",
            Some("cancelled")
        )]),
        None
    );
}

#[test]
fn finds_first_failed_step_with_a_github_log_link() {
    let body: WorkflowJobsResponse = serde_json::from_value(serde_json::json!({
        "total_count": 4,
        "jobs": [
            {"conclusion": "success", "html_url": "https://github.com/acme/app/actions/runs/1/job/2",
             "steps": [{"name": "Allowed to fail", "conclusion": "failure", "number": 2}]},
            {"conclusion": "failure", "html_url": "https://example.com/job",
             "steps": [{"name": "Unexpected host", "conclusion": "failure", "number": 2}]},
            {"conclusion": "failure", "html_url": "https://github.com/acme/app/actions/runs/1/job/3"},
            {"conclusion": "failure", "html_url": "https://github.com/acme/app/actions/runs/1/job/4",
             "steps": [
                {"name": "Setup", "conclusion": "success", "number": 1},
                {"name": " Typecheck ", "conclusion": "failure", "number": 3},
                {"name": "Tests", "conclusion": "skipped", "number": 4}
             ]}
        ]
    }))
    .unwrap();
    assert_eq!(find_failure_step(&body.jobs[..3]), None);
    assert_eq!(
        find_failure_step(&body.jobs),
        Some(GitCiFailureStep {
            name: "Typecheck".into(),
            log_url: "https://github.com/acme/app/actions/runs/1/job/4#step:3:1".into(),
        })
    );
}

#[test]
fn reuses_failure_details_only_for_the_same_run_attempt() {
    let mut run = sample_run(1, "Web CI", "abc", "completed", Some("failure"));
    let mut previous = summarize_workflow_runs(std::slice::from_ref(&run)).unwrap();
    let mut same = previous.clone();
    previous.failure_step = Some(GitCiFailureStep {
        name: "Typecheck".into(),
        log_url: "https://github.com/acme/app/actions/runs/1/job/4#step:3:1".into(),
    });
    reuse_failure_step(&mut same, Some(&previous));
    let json = serde_json::to_value(&same).unwrap();
    assert_eq!(json["failureStep"]["name"], "Typecheck");
    assert_eq!(
        json["failureStep"]["logUrl"],
        "https://github.com/acme/app/actions/runs/1/job/4#step:3:1"
    );
    assert!(json.get("failedRun").is_none());
    assert!(json.get("jobsRetryAt").is_none());

    run.run_attempt = Some(2);
    let mut rerun = summarize_workflow_runs(&[run]).unwrap();
    reuse_failure_step(&mut rerun, Some(&previous));
    assert!(rerun.failure_step.is_none());
    assert!(serde_json::to_value(&rerun)
        .unwrap()
        .get("failureStep")
        .is_none());
}

#[test]
fn extracts_password_from_git_credential_output() {
    let stdout = "protocol=https\nhost=github.com\nusername=octocat\npassword=ghp_secret123\n";
    assert_eq!(
        parse_git_credential_password(stdout).as_deref(),
        Some("ghp_secret123")
    );
    assert_eq!(parse_git_credential_password("protocol=https\npassword=\n"), None);
}
