# Phiên CAD trong chat MutiS

Chuyển quyền quản lý phiên, vùng chọn, đề xuất, nhận diện lệnh tiếp nối và lịch sử sang Rust. Dùng chung API cho chat và trình chỉnh sửa. Kiểm tra khôi phục, xung đột phiên bản, cách ly và hoàn tác trên backend. Giữ các số giai đoạn bên dưới.

| Số | Tên | Hoàn thành khi | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Phiên CAD | Tiếp tục đúng dự án, cách ly giữa chat | partial | Rust lưu theo chat và UUID dự án, mở lại từ đĩa, cách ly và chuyển bản nháp sang chat mới đạt. Chưa thử chuyển chat trực tiếp trên desktop. |
| 2 | Vùng chọn | Giữ chi tiết và mặt đã chọn khi gửi lệnh | partial | API select lưu ID và ghi chú mặt, kiểm thử truyền vào prompt đạt. Chưa thử chọn thành ly trên giao diện. |
| 3 | Đề xuất | Lưu đề xuất chờ xác nhận, không áp dụng hai lần | partial | Kiểm thử stage, mở lại, cancel, sai token và xác nhận đồng thời đạt. Chưa thử xem trước với AI thật. |
| 4 | Lệnh tiếp nối | Hiểu xác nhận và chỉnh sửa, giữ chat thường | partial | Rust nhận diện lệnh tiếp nối và loại trừ câu thông thường trong bộ ca mẫu. Chưa thử hội thoại desktop. |
| 5 | Phiên bản | Chặn đề xuất cũ, hoàn tác được | partial | API Rust từ chối phiên bản cũ, giữ 20 bước và bỏ redo khi rẽ nhánh. Chưa nghiệm thu nút và ô chat trên desktop. |

## Bằng chứng

- `src/api/cad/session.rs` và `src/api/cad/session/tests.rs`. Rust 1.94.1 chạy `cargo test --offline --features native-step -- api::cad::session cad_ api::chat::skills features::addons::skills` đạt 16/16. Dùng HTTP request qua Axum Handler trong tiến trình với thư mục QA tạm. Chưa kiểm middleware, máy chủ đang chạy và hệ thống đăng nhập qua mạng.
- Node 24.15.0, MSCAD_LOCAL=1 và MUTIS_CAD_TEST_URL=http://127.0.0.1:7878, `node --test --test-concurrency=1 "web/scripts/test-*.mjs"` đạt 34/34. OCCT dùng dịch vụ đang chạy. Kiểm thử nhận diện lệnh tiếp nối và xác nhận phiên chuyển sang Rust. TypeScript và build web đạt. ESLint còn cảnh báo closeOrientation ở model-pane.tsx.
- `POST /api/cad/session` ghi tệp trong cad-sessions bên cạnh cấu hình. Mở đúng dự án trong cùng chat để khôi phục. Web vẫn giữ bản nháp localStorage. Xóa bản nháp web chưa dọn tệp phiên backend. Không tự mở lại tab sau khi khởi động.

## Rà soát phần còn ở web

1. Ưu tiên chuyển `cad-program.ts` (biểu thức, biên dịch program, đo kiểm và vòng sửa) cùng `ai-cad.ts` (legacyProposal, kiểm tra payload) vào Rust. API hiện nhận tài liệu đã biên dịch, kiểm tra cấu trúc cơ bản và phiên bản. Cần tái dựng và kiểm chứng độc lập bằng OCCT trước khi cho ứng dụng khác gửi đề xuất trực tiếp.
2. Tập trung nhận diện yêu cầu tạo mới, tạo prompt và chọn ngữ cảnh tại backend bên cạnh skill Rust. Giữ hiển thị lời đáp và xử lý thao tác chọn ở giao diện.
3. Chuyển assemblyTransform, solidRequest trong mscad.ts và tính hình chiếu, xuất DXF/PDF trong technical.ts để kiểm tra cùng một kết quả ở nhiều giao diện. Giữ camera, tương tác chuột, tô sáng và bộ nhớ đệm GPU ở web.
4. Đồng bộ vòng đời bản nháp với dữ liệu phiên, bổ sung dọn phiên và kiểm tra phục hồi khi mất kết nối. Chỉ bỏ bản sao localStorage sau khi kiểm tra di chuyển dữ liệu cũ.

