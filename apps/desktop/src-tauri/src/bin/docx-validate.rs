use docpilot_lib::documents::{package::validate_docx_package, read_bounded};
use std::{env, path::Path};
fn main() {
    let args: Vec<_> = env::args().collect();
    let result = (|| -> docpilot_lib::error::Result<()> {
        let path = args.get(1).ok_or_else(|| {
            docpilot_lib::error::Error::new("usage", "docx-validate EXPORTED.docx [SOURCE.docx]")
        })?;
        let source = args
            .get(2)
            .map(|p| {
                read_bounded(Path::new(p))
                    .and_then(|bytes| validate_docx_package(&bytes, None).map(|p| p.manifest))
            })
            .transpose()?;
        let bytes = read_bounded(Path::new(path))?;
        let package = validate_docx_package(&bytes, source.as_ref())?;
        println!(
            "{}",
            serde_json::json!({"valid":true,"parts":package.parts.len(),"sha256":docpilot_lib::storage::hash(&bytes)})
        );
        Ok(())
    })();
    if let Err(e) = result {
        eprintln!("{}: {}", e.code, e.message);
        std::process::exit(1);
    }
}
