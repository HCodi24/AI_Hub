//! Rule: every chat that changes code runs the project's tests before saying it is done.
pub const RULE: &str = concat!(
    "- After changing code, run the build and tests that cover it, the way the project's CI runs them, before saying you are done. ",
    "State the command and its result. If you could not run it, say so and do not call the work finished. ",
    "If those tests need containers (a compose file, CI services, Testcontainers), run `docker info` first; when it fails, do not run them, say they need Docker or Kiri and count them as not verified. ",
    "Never delete or weaken a test to make it pass."
);
