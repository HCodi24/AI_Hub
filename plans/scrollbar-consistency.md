# Đồng bộ thanh cuộn MutiS

| STT | Giai đoạn | Tiêu chí hoàn thành | Trạng thái | Bằng chứng |
| --- | --- | --- | --- | --- |
| 1 | Rà CSS | Xác định CSS chung, quy tắc riêng và vùng ẩn thanh cuộn | done | _app.page.tsx nạp globals.css. ScrollArea, composer và model-pane có kiểu riêng. preview-tabs và turn-navigator ẩn thanh cuộn. |
| 2 | Đồng bộ | Dùng chung thanh 8px bo tròn, nền trong, đậm khi rê chuột, bỏ mũi tên và giữ vùng ẩn | done | globals.css áp dụng cho hai trục trên Chromium. Đã rà web/src, chỉ còn hai vùng ẩn và dự phòng thin cho trình duyệt khác. |
| 3 | Kiểm tra | Chạy kiểm thử liên quan, build web và đối chiếu CSS đầu ra | done | Node 24.15.0, 34/34 đạt (chat-activity, composer-draft, preview-selection, reply-preview). npm run build thành công. CSS trong web/out giữ 8px, ẩn nút, nền trong, bo tròn, hover và hai vùng ẩn. Chưa xem trên desktop. |
