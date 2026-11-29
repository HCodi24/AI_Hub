use super::list::sorted_entries;
use super::read::{read_text_file, ReadFileError, MAX_FILE_BYTES};
use std::fs;

#[test]
fn sorts_directories_first_and_names_without_case() {
    let dir = std::env::temp_dir().join(format!("mutis-folder-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&dir).unwrap();
    for name in ["Zebra", "apple"] {
        fs::create_dir(dir.join(name)).unwrap();
    }
    for name in ["Bear.txt", "ant.txt"] {
        fs::write(dir.join(name), b"").unwrap();
    }

    let entries = sorted_entries(&dir.to_string_lossy());
    for name in ["Bear.txt", "ant.txt"] {
        fs::remove_file(dir.join(name)).unwrap();
    }
    for name in ["Zebra", "apple"] {
        fs::remove_dir(dir.join(name)).unwrap();
    }
    fs::remove_dir(&dir).unwrap();

    assert_eq!(
        entries.unwrap(),
        [
            (true, "apple".to_owned()),
            (true, "Zebra".to_owned()),
            (false, "ant.txt".to_owned()),
            (false, "Bear.txt".to_owned()),
        ],
    );
}

#[test]
fn rejects_a_missing_directory() {
    let missing = std::env::temp_dir().join(format!("mutis-folder-{}", uuid::Uuid::new_v4()));
    assert_eq!(
        sorted_entries(&missing.to_string_lossy()).unwrap_err().kind(),
        std::io::ErrorKind::NotFound,
    );
}

#[test]
fn reads_a_utf8_text_file() {
    let file = std::env::temp_dir().join(format!("mutis-file-{}.txt", uuid::Uuid::new_v4()));
    let body = "Xin chào\nDòng hai";
    fs::write(&file, body).unwrap();

    let result = read_text_file(&file.to_string_lossy());
    fs::remove_file(&file).unwrap();

    assert_eq!(result, Ok((body.to_owned(), false)));
}

#[test]
fn rejects_binary_and_non_regular_files() {
    let dir = std::env::temp_dir().join(format!("mutis-bin-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&dir).unwrap();
    let nul_file = dir.join("binary.bin");
    let invalid_utf8 = dir.join("latin1.txt");
    fs::write(&nul_file, b"abc\0def").unwrap();
    fs::write(&invalid_utf8, [0xff_u8, 0xfe, 0xfd]).unwrap();

    let nul_res = read_text_file(&nul_file.to_string_lossy());
    let utf8_res = read_text_file(&invalid_utf8.to_string_lossy());
    let dir_res = read_text_file(&dir.to_string_lossy());
    let missing_res = read_text_file(&dir.join("missing.txt").to_string_lossy());

    fs::remove_file(&nul_file).unwrap();
    fs::remove_file(&invalid_utf8).unwrap();
    fs::remove_dir(&dir).unwrap();

    assert_eq!(nul_res, Err(ReadFileError::NotText));
    assert_eq!(utf8_res, Err(ReadFileError::NotText));
    assert_eq!(dir_res, Err(ReadFileError::Unreadable));
    assert_eq!(missing_res, Err(ReadFileError::Unreadable));
}

#[test]
fn truncates_large_files_at_the_cap_without_splitting_utf8() {
    let file = std::env::temp_dir().join(format!("mutis-large-{}.txt", uuid::Uuid::new_v4()));
    let mut payload = "a".repeat(MAX_FILE_BYTES - 1);
    payload.push_str("ế thêm nội dung");
    fs::write(&file, &payload).unwrap();

    let result = read_text_file(&file.to_string_lossy());
    fs::remove_file(&file).unwrap();

    let (content, truncated) = result.unwrap();
    assert!(truncated);
    assert_eq!(content.len(), MAX_FILE_BYTES - 1);
    assert!(content.bytes().all(|b| b == b'a'));
}
