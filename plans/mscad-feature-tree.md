# Cây dựng hình MSCAD

| Số | Tên | Tiêu chí hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Gộp cây | Mỗi chi tiết mở được các bước và Sketch tương ứng, sửa đúng đối tượng, bỏ bảng riêng, giữ ẩn hiện | done | web/scripts/reply-preview.test.cjs đối chiếu từng chi tiết mẫu P4, mở bước và Sketch theo ID, kiểm tra ẩn hiện nhánh. |
| 2 | Đồng bộ 3D | Chọn trên mô hình mở đúng nhánh, chọn trên cây đồng bộ chi tiết | done | Kiểm thử thành phần mô phỏng chọn mặt, kiểm tra ID, mở cả nhánh cha và chi tiết. Kiểm tra sự kiện chọn hàng và mở đúng hộp sửa khi phiên chưa đồng bộ. |
| 3 | Kiểm thử | Kiểm tra kiểu, kiểm thử cây với mẫu 99 chi tiết và hồi quy | done | TypeScript và Next build đạt. Node 24.15.0 chạy 4 bộ Web, 67 đạt, 12 bỏ qua, 0 lỗi. target/feature-tree-test.log và target/feature-tree-build.log. Chưa thử trực quan trên ứng dụng đang chạy. |
