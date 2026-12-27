# Bộ vẽ CAD MutiS (.mscad)

Lập ngày 2026-12-27 từ lộ trình và báo cáo trong chat CAD. Trạng thái dựa trên báo cáo của AI, chưa kiểm tra lại mã nguồn hay chạy thử.
`docs/design/step-roadmap.md` là lộ trình đọc STEP, đánh số riêng.

Trạng thái: `todo` (chưa làm), `partial` (một phần), `done` (đã kiểm tra đủ tiêu chí).

| # | Giai đoạn | Xong khi | Trạng thái | Bằng chứng / còn thiếu |
|---|---|---|---|---|
| 1 | Nền tảng CAD Engine | Tự dựng hộp 100 × 50 × 20 mm, đúng thể tích, xuất STEP không cần SOMA | partial | Bốn khối cơ bản qua kiểm thử STEP; chưa thử trên giao diện, chưa hủy được phép tính OCCT đang chạy |
| 2 | Quản lý dự án | Đóng app, mở lại dự án và sửa tiếp được | partial | `.mscad` v1 lưu/mở, hoàn tác qua kiểm thử; chưa thử trên giao diện |
| 3 | Sketch 2D | Vẽ được bằng chuột trên XY, XZ, YZ và mặt chi tiết | partial | Kiểm thử và build đạt; chưa thử bằng chuột |
| 4 | Ràng buộc hình học | Đổi kích thước thì đối tượng liên quan cập nhật đúng | partial | Bộ giải Rust qua kiểm thử; chưa thử bằng chuột |
| 5 | Dựng hình 3D | Đùn, cắt, bo, vát và các phép dựng từ Sketch chạy đúng | partial | 12 phép qua STEP; mỗi Sketch chỉ một biên dạng kín, chưa thử trên giao diện |
| 6 | Parametric Engine | Sửa đùn 20 → 30 mm thì các bước phụ thuộc tự dựng lại | partial | Ví dụ 20 → 30 mm đạt; chưa xử lý đủ Topological Naming, chưa thử trên desktop |
| 7 | AI CAD tích hợp | AI dùng chung bộ lệnh, xem trước, áp dụng, hoàn tác | partial | AI mới có hai nhóm lệnh `plate` và `edit`; chưa thử với model thật |
| 8 | Assembly | Part, Mate, di chuyển/cố định, va chạm, Exploded View, BOM | partial | Đang làm trong chat CAD; Mate theo gốc và trục cục bộ, chưa chọn được hai mặt bất kỳ |
| 9 | Bản vẽ kỹ thuật | Hình chiếu, hình cắt, kích thước, khung tên, PDF/DXF, đồng bộ mô hình | partial | Đang làm trong chat CAD, chờ kiểm thử và build |
| 10 | Tối ưu hiệu năng | Đạt mục tiêu đo: Sketch 60 FPS, mở file STEP 90 MB trở lên | todo | |
