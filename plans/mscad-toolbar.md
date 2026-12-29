# Thanh công cụ ngang MSCAD

| STT | Giai đoạn | Tiêu chí hoàn thành | Trạng thái | Bằng chứng |
| --- | --- | --- | --- | --- |
| 1 | Rà bố cục | Xác định vị trí điều khiển, bảng trái và các chế độ chỉnh sửa | done | ProjectPane truyền actions vào cây bên trái của ModelPane. Sketch 2D và bản vẽ kỹ thuật có hàng lệnh riêng. |
| 2 | Thanh ngang | Đưa lệnh lên trên, nhóm Sketch và Tạo khối, thu gọn khi hẹp, giữ bảng trái cho chi tiết và cây dựng hình | done | ProjectPane đặt thanh lệnh trước ModelPane, không truyền actions vào cây. project-pane.module.css thu lệnh vào menu ở 680px và thu nhãn ở 420px. |
| 3 | Kiểm tra | Kiểm thử thao tác thanh ngang, chạy kiểm thử liên quan và build web | done | Node 24.15.0 đạt 34/34 bài chat và preview, 7/7 bài cache và nhãn mô hình. Đã thử chuyển menu, Esc, bản trống và xem trước AI. npm run build và TypeScript đạt, CSS đầu ra có cả hai ngưỡng. test-cad-tools.cjs --edges đạt. Chưa kiểm tra desktop hoặc đọc và xuất lại hai mẫu STEP ngoài kho. |
