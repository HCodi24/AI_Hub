# Trợ lý CAD theo ngữ cảnh

| Số | Tên | Hoàn thành khi | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Ngữ cảnh Rust | Giữ dự án, vùng chọn và đề xuất qua các lượt | done | 7b59060, cad_session_api kiểm tra 3 câu tiếp nối giữ STEP #12, yêu cầu trước và đề xuất của phiên. |
| 2 | Công cụ CAD | Chat và AI CAD dùng chung lệnh đọc, tạo, sửa, xem trước, đo, áp dụng và hoàn tác | partial | API phiên dùng chung. Chưa có bộ công cụ độc lập cho AI gọi đo và dựng trực tiếp. |
| 3 | Bộ xử lý Rust | Rust biên dịch, kiểm tra chương trình CAD và tham số | partial | 7b59060, compiler.rs và expression.rs. Đạt kiểm tra plate, edit, program, cập nhật biến, giới hạn và biểu thức sai. Còn xác minh hình học qua giao diện và kiểm tra tương đương đầy đủ. |
| 4 | AI chọn thao tác | AI phân biệt trò chuyện, tư vấn, yêu cầu dựng và chỉnh sửa theo ngữ cảnh | partial | Kiểm thử phản hồi văn bản và mã lượt. Chưa đối chiếu AI thật. |
| 5 | Đồng bộ | Khôi phục phiên, giữ vùng chọn hợp lệ, chặn đề xuất cũ | partial | Kiểm tra mở lại, phiên bản cũ và xác nhận đồng thời đạt. Chưa thử vùng chọn thật sau khi thay đổi hình học. |
| 6 | Nghiệm thu | Thử chuỗi chỉnh sửa ly và chuyển chủ đề với nhiều mô hình AI | partial | Kiểm thử tự động trước các thay đổi đồng thời tiếp theo đạt 17 Rust và 35 web. Chưa thử nhiều mô hình AI thật. |

Lệnh kiểm tra: `cargo test --offline --features native-step -- api::cad::session cad_ api::chat::skills features::addons::skills` và `node --test --test-concurrency=1 "web/scripts/test-*.mjs"` với MSCAD_LOCAL=1 và MUTIS_CAD_TEST_URL=http://127.0.0.1:7878. Chưa xác nhận kết quả build web mới nhất.
