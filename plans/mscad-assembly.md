# Tách module lắp ráp MSCAD

| Mục | Tên | Tiêu chí hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Tổ chức assembly | Dùng assembly/mod.rs, tách nghiệp vụ và kiểm thử, giữ các lời gọi cũ | done | Đã chuyển 20 hàm vào mod.rs, contacts.rs, drainage.rs, clearance.rs, profiles.rs và repair.rs. Giữ mechanical.rs, tách tests.rs. Đối chiếu với Git khớp toàn bộ thân hàm sau khi chuẩn hóa đường dẫn mates. |
| 2 | Kiểm chứng | Kiểm tra biên dịch mặc định, chạy kiểm thử lắp ráp native-step, đối chiếu mã gốc | done | cargo check --tests đạt, còn cảnh báo panel_offset ở mates.rs. 14/14 kiểm thử assembly với native-step đạt, mã kiểm thử khớp bản gốc sau khi bỏ thụt dòng. Xem target/assembly-default-final.log và target/assembly-native-final.log. |
