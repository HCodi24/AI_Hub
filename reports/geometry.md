# SpaceSift 0.2.0 — kiểm tra lưới chiều sâu

Trong bốn lượt dựng 15597 và 197339, ba lượt phải sửa plane.label và một lượt thất bại do kích thước. Lỗi phổ biến nhất thuộc lệnh CAD. Không có căn cứ để dùng phân đoạn ảnh sửa lỗi này. Riêng bản tự động 197339 chỉ có 3/16 ô chiều sâu. Thử chia nhỏ vùng để kiểm tra mức mất thông tin.

Chạy python scripts/spacesift-grid.py từ AI_Hub trên Windows với psutil và kho SpaceSift bên cạnh. SHA-256 của spacesift.exe là 2AE79F875D71775A92B251B691F866A8023BB979D3D4D1317DFBFCAB4B4DF033. Dùng 17 ảnh nội thất tập test trừ 15597, 197339 và 203842. Ảnh đã từng dùng đo độ sâu, chưa phải tập độc lập mới.

Lấy ô chứa mỗi điểm đã gắn nhãn. Dùng trung vị độ sâu tương đối làm tròn theo phần trăm, bỏ ô có IQR trên 0,12. Bỏ cặp thiếu ô hoặc chênh không quá 4,5 điểm. Đây là phép đọc lưới tự động, không đo khả năng AI đọc ảnh.

| Lưới | Đúng | Sai | Bỏ qua trên 102 cặp rõ | Kết luận trên 17 cặp mơ hồ |
|---|---:|---:|---:|---:|
| 4×4 | 0 | 0 | 102 | 0 |
| 8×8 | 8 | 4 | 90 | 1 |

Tất cả bốn lỗi nằm ở 211382. Trung vị khởi động và phân tích là 2.139 ms. Thêm 427 ms cho 64 lần inspect_region gồm cả trả ảnh cắt. Đỉnh bộ nhớ tiến trình SpaceSift là 360,32 MiB. Nhật ký cục bộ target/grid-results.txt ghi ID, bốn cột kết quả mỗi lưới theo thứ tự trên, hai thời gian ms và bộ nhớ byte.

Loại phương án 8×8 vì sai 33,3% trên số cặp rõ đã trả lời. Chưa chứng minh lưới 4×4 hữu ích. Trong báo cáo cũ SpaceSift/reports/depth-test.json, vùng 5×5 pixel đặt đúng điểm nhãn đạt 95 đúng, 7 bỏ qua trên cùng 102 cặp. Điểm nhãn không có khi dựng thật. Cần thử chọn điểm tự động trên ảnh mới và đo lại tỷ lệ dựng thành công trước khi đổi bản đang dùng.
