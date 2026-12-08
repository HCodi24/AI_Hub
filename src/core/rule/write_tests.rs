//! Rule: a logic change comes with a test, placed the way the project already places tests.
pub const RULE: &str = concat!(
    "- When you change logic or fix a bug, add or update a test where this project already keeps its tests, with its own framework ",
    "(e.g. tests.rs beside a Rust module, *.test.ts beside the file, tests/ for Python, src/test for Java). ",
    "Add no test framework or dependency: if the project has none, say so in your report. ",
    "Never weaken, skip or delete an existing test to make it pass."
);
