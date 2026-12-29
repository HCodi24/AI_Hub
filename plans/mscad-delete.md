# Xóa bản vẽ MSCAD

| STT | Giai đoạn | Điều kiện hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Xóa phiên CAD | Xóa các phiên của đúng bản vẽ, chặn mở lại, giữ nguyên bản khác và file đã xuất | done | cad_session_api kiểm tra 2 chat và 1 phiên độc lập, xóa lặp, trả 410 khi mở lại, giữ nguyên bản khác và file .mscad tạm. 9 kiểm thử phiên đạt. |
| 2 | Đồng bộ giao diện | Dọn bản nháp và ảnh, đóng các tab liên quan, chặn lưu lại và mở lại từ chat, báo lỗi khi xóa thất bại | done | reply-preview.test.cjs xác nhận giữ bản nháp khi nhận 500 hoặc thiếu xác nhận, dọn cả hai loại ảnh, đóng 4 nơi, chặn phản hồi muộn, mở lại và đồng bộ cửa sổ. Đã kiểm tra điều kiện chặn tự lưu trong ProjectPane. |
| 3 | Kiểm thử | Kiểm tra bằng dữ liệu tạm, chạy kiểm thử Rust, web và kiểm tra kiểu | done | 9 kiểm thử Rust đạt, gồm dọn tiếp sau gián đoạn. 34 kiểm thử web đạt, 2 bài đo STEP cần máy chủ riêng bỏ qua. TypeScript đạt, ESLint 0 lỗi và 16 cảnh báo. Chưa chạy trên giao diện thật. |
