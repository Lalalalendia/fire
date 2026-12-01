use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use syn::visit::{self, Visit};
use syn::{ItemMod, ItemUse, UseTree, Visibility};

const WARN_FANOUT: usize = 5;
const MAX_FANOUT: usize = 8;

type Module = Vec<String>;
type Exports = BTreeMap<Module, Module>;

#[derive(Default)]
struct References {
    scope: Module,
    modules: BTreeSet<Module>,
    paths: Vec<(Module, Module)>,
    exports: Exports,
}

impl References {
    fn record_use(&mut self, tree: &UseTree, mut path: Module, reexport: bool) {
        let binding = match tree {
            UseTree::Path(branch) => {
                path.push(branch.ident.to_string());
                self.record_use(&branch.tree, path, reexport);
                return;
            }
            UseTree::Group(group) => {
                for branch in &group.items {
                    self.record_use(branch, path.clone(), reexport);
                }
                return;
            }
            UseTree::Name(name) if name.ident == "self" => path.last().cloned(),
            UseTree::Name(name) => {
                path.push(name.ident.to_string());
                path.last().cloned()
            }
            UseTree::Rename(rename) => {
                if rename.ident != "self" {
                    path.push(rename.ident.to_string());
                }
                Some(rename.rename.to_string())
            }
            UseTree::Glob(_) => None,
        };
        if reexport && let Some(binding) = binding {
            let mut exported = self.scope.clone();
            exported.push(binding);
            self.exports.insert(exported, absolute(&self.scope, &path));
        }
        // The root's public reexports define the crate API.
        if !reexport || !self.scope.is_empty() {
            self.paths.push((self.scope.clone(), path));
        }
    }

    fn fanout(&self, modules: &BTreeSet<Module>, exports: &Exports) -> BTreeSet<Module> {
        self.paths
            .iter()
            .filter_map(|(scope, path)| {
                let mut target = absolute(scope, path);
                for _ in 0..=exports.len() {
                    if let Some(size) = (1..=target.len())
                        .rev()
                        .find(|&n| exports.contains_key(&target[..n]))
                    {
                        let mut expanded = exports[&target[..size]].clone();
                        expanded.extend_from_slice(&target[size..]);
                        target = expanded;
                    } else {
                        break;
                    }
                }
                while !target.is_empty() && !modules.contains(&target) {
                    target.pop();
                }
                (!target.is_empty() && !self.modules.contains(&target)).then_some(target)
            })
            .collect()
    }
}

impl<'ast> Visit<'ast> for References {
    fn visit_item_mod(&mut self, node: &'ast ItemMod) {
        if node.content.is_some() {
            self.scope.push(node.ident.to_string());
            self.modules.insert(self.scope.clone());
            visit::visit_item_mod(self, node);
            self.scope.pop();
        }
    }

    fn visit_item_use(&mut self, node: &'ast ItemUse) {
        if node.leading_colon.is_none() {
            self.record_use(
                &node.tree,
                Vec::new(),
                !matches!(node.vis, Visibility::Inherited),
            );
        }
    }

    fn visit_path(&mut self, node: &'ast syn::Path) {
        if node.leading_colon.is_none() && node.segments.len() > 1 {
            let path = node
                .segments
                .iter()
                .map(|segment| segment.ident.to_string());
            self.paths.push((self.scope.clone(), path.collect()));
        }
        visit::visit_path(self, node);
    }
}

fn absolute(scope: &[String], path: &[String]) -> Module {
    let mut result = scope.to_vec();
    let mut rest = path;
    if let Some((head, tail)) = rest.split_first() {
        match head.as_str() {
            "crate" => {
                result.clear();
                rest = tail;
            }
            "self" => rest = tail,
            "super" => {
                while let Some((head, tail)) = rest.split_first() {
                    if head != "super" {
                        break;
                    }
                    result.pop();
                    rest = tail;
                }
            }
            _ => {}
        }
    }
    result.extend_from_slice(rest);
    result
}

fn rust_files(directory: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for entry in fs::read_dir(directory).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        let kind = entry.file_type().unwrap();
        if kind.is_dir() {
            files.extend(rust_files(&path));
        } else if kind.is_file() && path.extension().is_some_and(|ext| ext == "rs") {
            files.push(path);
        }
    }
    files.sort();
    files
}

fn module_path(path: &Path) -> Module {
    let mut module: Module = path
        .parent()
        .unwrap()
        .iter()
        .map(|component| component.to_str().unwrap().into())
        .collect();
    let name = path.file_stem().unwrap().to_str().unwrap();
    if name != "mod" && !(module.is_empty() && matches!(name, "lib" | "main")) {
        module.push(name.into());
    }
    module
}

fn parse(path: &Path, scope: Module, source: &str) -> References {
    let file =
        syn::parse_file(source).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    let mut refs = References {
        modules: BTreeSet::from([scope.clone()]),
        scope,
        ..Default::default()
    };
    refs.visit_file(&file);
    refs
}

#[test]
fn production_modules_respect_fanout_budget() {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let mut failures = Vec::new();
    for entry in fs::read_dir(crates).unwrap() {
        let root = entry.unwrap().path().join("src");
        if !root.is_dir() {
            continue;
        }
        let mut files = Vec::new();
        let mut modules = BTreeSet::new();
        let mut exports = BTreeMap::new();
        for path in rust_files(&root) {
            let relative = path.strip_prefix(&root).unwrap();
            let refs = parse(
                &path,
                module_path(relative),
                &fs::read_to_string(&path).unwrap(),
            );
            modules.extend(refs.modules.iter().cloned());
            exports.extend(refs.exports.clone());
            files.push((path, refs));
        }
        for (path, refs) in files {
            let dependencies = refs.fanout(&modules, &exports);
            if dependencies.len() > WARN_FANOUT {
                let message = format!(
                    "{}: {} local module dependencies ({})",
                    path.strip_prefix(crates).unwrap().display(),
                    dependencies.len(),
                    dependencies
                        .iter()
                        .map(|path| path.join("::"))
                        .collect::<Vec<_>>()
                        .join(", ")
                );
                eprintln!("fan-out: {message}");
                if dependencies.len() > MAX_FANOUT {
                    failures.push(message);
                }
            }
        }
    }
    assert!(
        failures.is_empty(),
        "fan-out exceeded {MAX_FANOUT}:\n{}",
        failures.join("\n")
    );
}

#[test]
fn fanout_counts_grouped_imports_reexports_and_qualified_paths_once() {
    let path = Path::new("source.rs");
    let facade = parse(path, vec![], "pub use vault::Balance as Amount;");
    let refs = parse(
        path,
        vec!["cabinet".into(), "report".into()],
        r#"
        use crate::{Amount, vault::Balance, chart::Series};
        use super::{ledger, ledger::Entry};
        fn run() { crate::rates::load(); }
        const TEXT: &str = "crate::dummy::value()";
    "#,
    );
    let modules = [
        vec!["vault".into()],
        vec!["chart".into()],
        vec!["rates".into()],
        vec!["dummy".into()],
        vec!["cabinet".into()],
        vec!["cabinet".into(), "ledger".into()],
    ]
    .into();
    assert_eq!(
        refs.fanout(&modules, &facade.exports),
        [
            vec!["vault".into()],
            vec!["chart".into()],
            vec!["rates".into()],
            vec!["cabinet".into(), "ledger".into()],
        ]
        .into()
    );
}
