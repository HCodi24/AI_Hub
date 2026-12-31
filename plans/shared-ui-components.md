# Đồng bộ component MutiS

| Số | Giai đoạn | Tiêu chí hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Kiểm kê | Đếm các thẻ JSX trong web/src và xác định component sẵn có | done | rg trước chuyển đổi ghi nhận 182 button, 83 input, 13 textarea, 24 select và 4 dialog, gồm cả phần triển khai chung. Đã có 170 Button, 34 IconButton, 17 Dropdown, 9 Dialog và 25 Switch. |
| 2 | Component chung | Thống nhất bộ chọn, trường nhập, nút, hộp thoại, thẻ và thanh công cụ. Dùng lại token, Switch, TooltipLayer và ContextMenu | done | web/src/components gồm button, select, input, surface. Các biến kích thước và bo góc ở web/src/styles/tokens.css. Giữ Switch, TooltipLayer và ContextMenu hiện có. |
| 3 | Áp dụng | Các màn hình dùng component chung, giữ ref, loại nút, giá trị biểu mẫu và cách mở hộp thoại | done | Chuyển 73 tệp JSX. 181 nút giữ kiểu riêng qua Button plain, 82 Input, 13 Textarea, 22 Dropdown chuyển mới. DialogSurface giữ thẻ dialog và ref. shared-ui.test.cjs kiểm tra markup và thuộc tính. |
| 4 | Kiểm thử | Kiểm tra kiểu, kiểm thử DOM, kiểm tra việc dùng component và chạy bộ kiểm thử Web liên quan | done | Node 24.15.0, npm run typecheck -- --incremental false đạt. node --test "scripts/*.test.cjs" scripts/test-mscad.mjs scripts/test-ai-cad.mjs scripts/test-cad-exports.mjs trong web đạt 117, lỗi 0, bỏ qua 12. PostCSS đọc được 106 tệp CSS. git diff --check không có lỗi khoảng trắng. |

Kiểm thử DOM dùng HTML kết xuất trên máy chủ và kiểm tra thuộc tính React. Chưa kiểm tra trực quan trên ứng dụng đang chạy. Trình duyệt thiếu hỗ trợ base-select vẫn dùng bộ chọn gốc của hệ điều hành.
