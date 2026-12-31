use anyhow::{ensure, Context, Result};
use serde_json::{Map, Value};

struct Parser<'a> {
    rest: &'a str,
    vars: &'a Map<String, Value>,
    index: usize,
}
impl Parser<'_> {
    fn eat(&mut self, c: char) -> bool {
        self.rest = self.rest.trim_start();
        if let Some(next) = self.rest.strip_prefix(c) {
            self.rest = next;
            true
        } else {
            false
        }
    }
    fn atom(&mut self) -> Result<f64> {
        if self.eat('-') {
            return Ok(-self.atom()?);
        }
        if self.eat('(') {
            let n = self.sum()?;
            ensure!(self.eat(')'), "Missing )");
            return Ok(n);
        }
        let number = self.rest.starts_with(|c: char| c.is_ascii_digit());
        let end = self
            .rest
            .find(|c: char| {
                if number {
                    !c.is_ascii_digit() && c != '.'
                } else {
                    !c.is_ascii_alphanumeric() && c != '_'
                }
            })
            .unwrap_or(self.rest.len());
        ensure!(end > 0, "Expected number or variable");
        let term = &self.rest[..end];
        self.rest = &self.rest[end..];
        if number {
            ensure!(!term.ends_with('.'), "Invalid number");
            return Ok(term.parse()?);
        }
        if term == "i" {
            return Ok(self.index as f64);
        }
        self.vars
            .get(term)
            .and_then(Value::as_f64)
            .context("Unknown CAD variable")
    }
    fn product(&mut self) -> Result<f64> {
        let mut n = self.atom()?;
        loop {
            if self.eat('*') {
                n *= self.atom()?
            } else if self.eat('/') {
                let d = self.atom()?;
                ensure!(d != 0.0, "Division by zero");
                n /= d
            } else {
                return Ok(n);
            }
        }
    }
    fn sum(&mut self) -> Result<f64> {
        let mut n = self.product()?;
        loop {
            if self.eat('+') {
                n += self.product()?
            } else if self.eat('-') {
                n -= self.product()?
            } else {
                return Ok(n);
            }
        }
    }
}
pub(in crate::api::cad) fn evaluate(expr: &str, vars: &Map<String, Value>, index: usize) -> Result<f64> {
    ensure!(expr.len() <= 128, "Expression too long");
    let mut p = Parser {
        rest: expr.strip_prefix('=').context("Expected =")?,
        vars,
        index,
    };
    let n = p.sum()?;
    ensure!(
        p.rest.trim().is_empty() && n.abs() <= 1e7,
        "Invalid CAD expression"
    );
    Ok(n)
}
