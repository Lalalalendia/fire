//! Experimental bounded XLSX decoder. No HTTP, database, or file persistence.
use std::collections::BTreeSet;
use std::io::{Cursor, Read};

use calamine::{DataRef, Reader, Xlsx};
use chrono::NaiveDate;
use zip::ZipArchive;

const MAX_FILE: usize = 512 * 1024;
const MAX_EXPANDED: u64 = 4 * 1024 * 1024;
const MAX_FILES: usize = 128;
const MAX_ROWS: usize = 301;
const MAX_COLUMNS: usize = 80;
const MAX_TEXT: usize = 48 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub enum Cell {
    Text(String),
    Number(String),
    Date(String),
    Empty,
}

#[derive(Debug)]
pub struct Sheet {
    pub name: String,
    pub cells: Vec<Vec<Cell>>,
}

fn invalid(message: &str) -> String {
    message.to_owned()
}

// ZIP sizes from the directory are not trusted as the only limit. Actually
// read every entry with a bounded reader, without extracting anything to disk.
fn check_archive(bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() || bytes.len() > MAX_FILE {
        return Err(invalid("Недопустимый размер файла XLSX."));
    }
    let mut archive =
        ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid("Некорректный архив XLSX."))?;
    if archive.is_empty() || archive.len() > MAX_FILES {
        return Err(invalid("Слишком много компонентов XLSX."));
    }
    let mut names = BTreeSet::new();
    let mut total = 0u64;
    for index in 0..archive.len() {
        let mut file = archive
            .by_index(index)
            .map_err(|_| invalid("Не удалось прочитать компонент XLSX."))?;
        let name = file.name().to_owned();
        if file.enclosed_name().is_none()
            || !names.insert(name.clone())
            || name.to_ascii_lowercase().contains("vbaproject")
            || name.to_ascii_lowercase().starts_with("xl/externallinks/")
        {
            return Err(invalid("Небезопасный или неподдерживаемый компонент XLSX."));
        }
        let remaining = MAX_EXPANDED - total;
        if file.size() > remaining {
            return Err(invalid("Слишком большой объём распакованных данных XLSX."));
        }
        let actual = std::io::copy(&mut (&mut file).take(remaining + 1), &mut std::io::sink())
            .map_err(|_| invalid("Повреждённый компонент XLSX."))?;
        if actual != file.size() || actual > remaining {
            return Err(invalid("Некорректный размер распакованного компонента."));
        }
        total += actual;
    }
    Ok(())
}

pub fn decode(bytes: &[u8], selected: Option<&str>) -> Result<Sheet, String> {
    check_archive(bytes)?;
    let mut workbook: Xlsx<_> =
        Xlsx::new(Cursor::new(bytes)).map_err(|_| invalid("Не удалось открыть XLSX."))?;
    let names = workbook.sheet_names();
    if names.is_empty() || names.len() > 20 {
        return Err(invalid("Нужна книга с 1–20 листами."));
    }
    let name = match selected {
        Some(name) if names.iter().any(|item| item == name) => name.to_owned(),
        None if names.len() == 1 => names[0].clone(),
        _ => return Err(invalid("Выберите лист выписки явно.")),
    };
    let mut reader = workbook
        .worksheet_cells_reader(&name)
        .map_err(|_| invalid("Не удалось открыть лист."))?;
    let mut cells: Vec<Vec<Cell>> = Vec::new();
    let mut text_bytes = 0usize;
    let mut prior = None;
    while let Some(record) = reader
        .next_cell_with_formula_metadata()
        .map_err(|_| invalid("Не удалось прочитать ячейку."))?
    {
        if record.formula.is_some() {
            return Err(invalid("Формулы в банковской выписке не поддерживаются."));
        }
        let (row, column) = (record.pos.0 as usize, record.pos.1 as usize);
        if row >= MAX_ROWS || column >= MAX_COLUMNS || prior.is_some_and(|p| p >= (row, column)) {
            return Err(invalid("Нужны до 300 строк и 80 колонок в обычном порядке."));
        }
        prior = Some((row, column));
        let value = match record.value {
            DataRef::Empty => Cell::Empty,
            DataRef::String(s) => Cell::Text(s),
            DataRef::SharedString(s) => Cell::Text(s.to_owned()),
            DataRef::Int(n) => Cell::Number(n.to_string()),
            DataRef::Float(n) if n.is_finite() => Cell::Number(n.to_string()),
            DataRef::DateTime(d) if d.is_datetime() && d.as_f64().fract() == 0.0 => {
                let date = d
                    .as_datetime()
                    .map(|value| value.date())
                    .filter(|date| {
                        *date >= NaiveDate::from_ymd_opt(1900, 3, 1).unwrap()
                            && *date <= NaiveDate::from_ymd_opt(9999, 12, 31).unwrap()
                    })
                    .ok_or_else(|| invalid("Неподдерживаемая дата Excel."))?;
                Cell::Date(date.to_string())
            }
            DataRef::DateTimeIso(s) => {
                let date = NaiveDate::parse_from_str(&s, "%Y-%m-%d")
                    .map_err(|_| invalid("Нужна дата без времени."))?;
                Cell::Date(date.to_string())
            }
            _ => return Err(invalid("Неподдерживаемый тип ячейки XLSX.")),
        };
        let len = match &value {
            Cell::Text(s) | Cell::Date(s) | Cell::Number(s) => s.len(),
            Cell::Empty => 0,
        };
        text_bytes += len;
        if text_bytes > MAX_TEXT {
            return Err(invalid("Слишком много текста в листе."));
        }
        cells.resize_with(cells.len().max(row + 1), Vec::new);
        let line = &mut cells[row];
        line.resize_with(line.len().max(column + 1), || Cell::Empty);
        line[column] = value;
    }
    let width = cells.iter().map(Vec::len).max().unwrap_or(0);
    if cells.len() < 2 || width == 0 || cells[0].len() != width {
        return Err(invalid("Нужны заголовки и хотя бы одна операция."));
    }
    for line in &mut cells {
        line.resize_with(width, || Cell::Empty);
        if line.iter().all(|cell| matches!(cell, Cell::Empty)) {
            return Err(invalid("Пустая строка внутри выписки."));
        }
    }
    if !cells[0].iter().all(|cell| matches!(cell, Cell::Text(s) if !s.trim().is_empty())) {
        return Err(invalid("Первая строка должна содержать текстовые заголовки."));
    }
    Ok(Sheet { name, cells })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn fixture(name: &str) -> Vec<u8> {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures");
        std::fs::read(dir.join(name)).unwrap()
    }

    #[test]
    fn exact_typed_values() {
        let sheet = decode(&fixture("valid.xlsx"), None).unwrap();
        assert_eq!(sheet.name, "Statement");
        assert_eq!(sheet.cells.len(), 3);
        assert_eq!(sheet.cells[1][0], Cell::Text("000001".into()));
        assert_eq!(sheet.cells[1][1], Cell::Date("2024-02-29".into()));
        assert_eq!(sheet.cells[1][2], Cell::Text("Income; quoted".into()));
        assert_eq!(sheet.cells[1][3], Cell::Number("1000.2".into()));
        assert_eq!(sheet.cells[2][3], Cell::Number("-20.01".into()));
    }

    #[test]
    fn reject_invalid_or_oversized_workbooks() {
        for name in [
            "formula.xlsx",
            "far-cell.xlsx",
            "oversize.xlsx",
            "missing-header.xlsx",
        ] {
            assert!(decode(&fixture(name), None).is_err(), "{name}");
        }
        assert!(decode(b"not an xlsx", None).is_err());
    }
}
