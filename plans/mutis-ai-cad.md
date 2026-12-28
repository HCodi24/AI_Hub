# MutiS AI CAD độc lập

| # | Tên | Hoàn thành khi | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Lệnh CAD | AI dùng được bốn khối gốc, Sketch và 12 lệnh hình học qua Rust | partial | test-cad-program.mjs dựng qua Rust/OCCT đủ 4 khối và 12 lệnh với Sketch. Chưa kiểm tra AI desktop tự tạo lệnh. |
| 2 | Nhiều chi tiết | Tạo và xem trước ghế 19 chi tiết trong một lượt | partial | Đã dựng 19 Part trong một đề xuất, đo 450 × 480 × 850 mm. Chưa xem trực tiếp trên giao diện. |
| 3 | Chương trình dựng hình | Hỗ trợ biến, biểu thức và lặp có giới hạn, từ chối mã tùy ý | done | test-cad-program.mjs kiểm tra biểu thức, biến H, lặp 2 và 5 lần, chặn mã tùy ý và repeat 101. |
| 4 | Đo và sửa | Đo kích thước, phát hiện sai lệch, gửi phản hồi cho AI sửa và kiểm lại | partial | OCCT đo sai 460 mm, kiểm lại 450 mm sau phản hồi giả lập. Đã kiểm giới hạn một lần sửa. Chưa thử với AI desktop. |
| 5 | Dự án hiện tại | Đọc cấu trúc, sửa nhiều chi tiết, bảo vệ khi dự án thay đổi | partial | Đã kiểm dữ liệu gửi gồm Part đang chọn, sửa hai chân và chặn phiên bản cũ. Chưa thử đổi dự án trong khi AI desktop trả lời. |
| 6 | Lịch sử và tham số | Thay đổi tham số cập nhật phần phụ thuộc, giữ chỉnh sửa tay, hoàn tác và mở lại .mscad | done | test-cad-program.mjs kiểm hoàn tác, làm lại, giữ sửa tay và mở lại .mscad qua backend. Đổi H từ 420 lên 430, mặt trên đo 460 mm. |
