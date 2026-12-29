# Chuyển yêu cầu từ chat sang MSCAD

| Số | Giai đoạn | Điều kiện nghiệm thu | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Nhận lệnh | Nhận đúng một lệnh độc lập, bỏ qua ví dụ và lệnh trùng | done | test-ai-cad.mjs kiểm tra lệnh độc lập, ví dụ, trích dẫn, khối mã và hai lệnh cùng phản hồi. |
| 2 | Tách bộ nhớ | Thẻ có khoảng trắng hoặc thiếu đóng không cản lệnh, không đưa bộ nhớ vào mô tả | done | Mẫu đèn USB 60 mm trả về undefined trước sửa. Sau sửa, cả ba biến thể thẻ đều trả đúng mô tả. |
| 3 | Trạng thái chat | Ẩn lệnh nội bộ và hiển thị trạng thái khi đang dựng | done | test-ai-cad.mjs kiểm tra văn bản theo từng ký tự và trạng thái chuyển sang MSCAD. composer-draft.test.cjs xác nhận trạng thái đang chạy đến khi nhận phản hồi. |
| 4 | Phục hồi | Báo lỗi khởi động, thử dựng lại giữ yêu cầu và ảnh, tránh gửi trùng | done | composer-draft.test.cjs mô phỏng tải lại lệnh cũ, phản hồi sai, thử lại hai lần liên tiếp và mở bản nháp thành công với đúng mô tả và ảnh. |
| 5 | Đọc bộ nhớ ở backend | Nhận thẻ có khoảng trắng và khác kiểu chữ, giữ lệnh CAD và chỉ lấy khối hoàn chỉnh | done | spaced_memory_preserves_cad_and_last_complete_update thất bại trước sửa, đạt sau sửa. Mẫu đèn USB 60 mm giữ nguyên lệnh và lấy đúng JSON hoàn chỉnh cuối cùng. |
| 6 | Lọc khi gửi và lưu | Không gửi nội dung bộ nhớ qua luồng chat hoặc ghi vào lịch sử trả lời, giữ tin người dùng, kiểm tra thẻ bị chia đoạn và đổi lượt | done | streamed_memory_matches_history_at_every_split thử từng vị trí cắt và từng ký tự. persist_clean_strips_memory_blocks_only_from_stored_assistant_messages kiểm tra lưu tạm. streamed_memory_reaches_only_the_memory_store kiểm tra SSE, đổi lượt, lịch sử cuối và kho bộ nhớ riêng. |

Ngày 29/12/2026, giai đoạn 1–4 chạy 10 bộ kiểm thử web với Node 24.15.0 và OCCT cục bộ, đạt 77/77. Hai bài trọng tâm đạt khi chạy lại. TypeScript đạt với `npm run typecheck -- --incremental false`. ESLint có 16 cảnh báo và 0 lỗi.

Giai đoạn 5–6 dùng Cargo 1.94.1, `cargo test --offline --features native-step --bin ai-hub -- features::memory:: api::chat:: --test-threads=1`. Tổng cộng 57 đạt, 1 bỏ qua do cần cấu hình SpaceSift và Codex CLI riêng. Hai bài thuộc nhóm api::chat::skills chạy riêng với TMP và TEMP trỏ vào target vì hạn chế đọc AppData. Năm bài web liên quan đều đạt. Bài SSE chạy trong tiến trình kiểm thử với sự kiện AI giả lập và dữ liệu tạm, không gọi AI thật. Chưa kiểm tra trên desktop hoặc chạy phiên đèn gốc.
