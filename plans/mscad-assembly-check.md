# Kiểm tra lắp ráp MSCAD

| # | Giai đoạn | Nghiệm thu | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Kiểm tra và căn lưới | Rust phát hiện chi tiết rời, sai liên kết và vượt biên, chỉ căn lưới khi có một vị trí hợp lệ | done | 2 kiểm thử project_build::assembly đạt trên OCCT, gồm hai ống, tranh vị trí và vật cản. Chỉ tự căn trục đứng, cùng đường kính và đúng cao độ. |
| 2 | Sửa và xác nhận | Yêu cầu AI sửa khi vị trí chưa rõ, chặn áp dụng nếu cụm chưa đạt | done | test-cad-exports.mjs qua API Rust và OCCT gọi hàm sửa với 2 ống, từ chối đổi hình học, sai cha và sai cao độ. Phản hồi AI mô phỏng. cad_session_api từ chối Apply và giữ nháp dù thiếu cờ incomplete. |
| 3 | Nghiệm thu | Kiểm tra ca đúng, sai, mơ hồ và lưu nháp, build ứng dụng | done | Rust CAD 43 đạt, 4 bỏ qua trong lượt chung. Chạy riêng web_client_native đạt 40 bài Node. Giao diện 25 + 13 đạt. cad_session_api chạy lại đạt. npm run build và cargo build --offline --features native-step --bin ai-hub đạt. Chưa thử trên desktop với phiên hộp thật và AI trực tiếp. |
