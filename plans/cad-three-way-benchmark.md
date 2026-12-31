| # | Giai đoạn | Điều kiện hoàn tất | Trạng thái | Bằng chứng |
|---|---|---|---|---|
|1|Đầu vào|Xác minh ảnh, prompt và Astra 6.3 Medium|done|target/cad3/ref.png và run.py, 4 ảnh tổng hợp từ cùng mẫu|
|2|Dựng|Ba lượt độc lập MSCAD + SpaceSift, MSCAD, SOMA|done|target/cad3/{space2,mscad2,soma}/log.jsonl, time.json và STEP. Hai lượt đầu mscad, space lỗi do hướng dẫn extrude thay vì fuse.|
|3|Đối chiếu|Ảnh cùng góc, kích thước đo, token vào/ra và thời gian|done|target/cad3/comparison.png và measure.json từng lượt. 120 × 80 × 90 mm, tấm 8, gân 6, 4 lỗ Ø12. Thời gian CLI riêng, không tính thao tác giao diện.|
