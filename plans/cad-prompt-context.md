# Tối ưu ngữ cảnh CAD

| STT | Giai đoạn | Điều kiện hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Phân loại tin nhắn | Tin thường và sửa giao diện không gửi bản vẽ, sửa CAD vẫn có ngữ cảnh | done | 9 kiểm thử phiên CAD đạt. cad_session_api tái hiện “chỉnh sửa cụm này” và kiểm tra có hoặc không chọn mặt. |
| 2 | Dữ liệu theo nhu cầu | Có danh sách rút gọn, đọc được chi tiết và liên kết cần thiết, giữ bản gốc | done | test-ai-cad.mjs kiểm tra 38 chi tiết, liên kết lắp ráp, phác thảo, đọc theo mã, từ chối mã lạ và so sánh bản gốc. |
| 3 | Chọn hướng dẫn CAD | Chỉ nạp hướng dẫn phù hợp và giữ quy tắc kiểm tra | done | cad_topics_and_defaults và cad_sections_are_complete_and_selective đạt. Kiểm tra giữ Validation và hướng dẫn được chỉ định. |
| 4 | Quản lý dung lượng | Kiểm tra giới hạn theo mô hình, tự thu gọn, thử bản vẽ lớn và tin nhắn thường | done | Thử mức 18.000 và trần 48.000 với 38 chi tiết giả lập. Đạt 23 kiểm thử Rust, 23 kiểm thử web và typecheck. Hai kiểm thử đo STEP cần máy chủ riêng đã bỏ qua. Chưa thử trực tiếp trên bản vẽ của người dùng. |
