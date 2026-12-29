# MSCAD – Bản nháp sai kích thước

| # | Giai đoạn | Nghiệm thu | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Trạng thái | Chat và Activity phân biệt dựng đủ nhưng sai kích thước | partial | chat-activity.test.cjs phân biệt 30/30 và 29/30. Đã bỏ tiền tố lỗi chung trong message-list.tsx. Chưa xem lại tin nhắn thật trên desktop. |
| 2 | Chẩn đoán | Đánh dấu chi tiết ở biên sai và cảnh báo khoảng hở | partial | test-cad-program.mjs kiểm tra biên trùng và khe 7 mm giả lập trên mẫu 334 × 414 × 170. Chưa xác minh chọn và phóng to trong khung 3D thật. Hộp bao chỉ chứng minh được khoảng cách tối thiểu. |
| 3 | Sửa và giữ | Có cách sửa an toàn, cho sửa tiếp mà không ghi đè bản gốc | partial | test-cad-program.mjs kiểm tra sửa khối hộp và dời khối rời, chặn sửa mơ hồ. reply-preview.test.cjs kiểm tra nút giữ nháp và khóa áp dụng. Cần thử chỉnh và hoàn tác trên desktop. Chưa phát lại cụm 30 chi tiết gốc. |
| 4 | Kiểm thử | Kiểm thử hồi quy và build thành công | done | Node 24.15.0 với OCCT cục bộ, 83/83 đạt trong test-cad-program, test-crab-box, test-mscad, test-ai-cad, reply-preview và chat-activity. npm.cmd run build thành công gồm TypeScript. |
