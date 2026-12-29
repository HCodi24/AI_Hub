# Tiếp tục bản vẽ MSCAD đang mở

| Số | Giai đoạn | Điều kiện nghiệm thu | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Nhận diện tham chiếu | Câu về hộp và đèn dùng bản đang mở, yêu cầu tách riêng và chat thường vẫn hoạt động | done | cad_session_api tái hiện câu gốc trả chat trước sửa, sau sửa trả edit. Kiểm tra cả yêu cầu tạo riêng, phủ định và câu hỏi ngoài CAD. |
| 2 | Chọn đúng tab | Không tự chuyển sang dự án trống khi đang bổ sung chi tiết, chặn kết quả sai phiên | done | composer-draft.test.cjs kiểm tra tín hiệu vẽ khi sửa và khi thiếu từ khóa, chỉ tạo tab thứ hai nếu yêu cầu vẽ riêng. Đổi tab khi chờ không gửi tiếp. |
| 3 | Giữ chi tiết | Bổ sung hộp giữ ID và hình học đèn, hướng dẫn AI chỉ gửi thay đổi | done | composer-draft.test.cjs xác nhận bốn ID có trong yêu cầu gửi AI. extending_lamp_preserves_existing_part_ids_and_geometry so sánh nguyên dữ liệu bốn chi tiết trước và sau khi thêm hộp, rồi sửa riêng chiều cao hộp theo ID. |
| 4 | Giữ bản dựng | Lưu bản dựng hợp lệ trước khi gửi ảnh, phục hồi được khi kiểm tra gián đoạn, kiểm tra cả sửa thành công | done | reply-preview.test.cjs kiểm tra lưu tạm trước khi gửi ảnh, sửa màu theo ID, mất mạng và mở lại không gọi AI thêm. Chỉ áp dụng một lần vào lịch sử hoàn tác. |
| 5 | Ghi nguyên nhân dừng | Phân biệt dừng thủ công, đổi tab và thay đổi dự án, không ghi đè bản mới | done | reply-preview.test.cjs mô phỏng dừng, chuyển tab, đóng tab, chuyển chat và đổi phiên. Cả năm trường hợp giữ bản lưu tạm và không áp dụng kết quả muộn. |

## Kiểm thử ngày 29/12/2026

- Cargo 1.94.1, `cargo test --offline --features native-step --bin ai-hub api::cad:: -- --test-threads=1` đạt 34, bỏ qua đo hiệu năng STEP và xếp cửa sổ thật. Bài API gọi bộ xử lý phiên với thư mục tạm.
- Node 24.15.0, `node --test --test-concurrency=1` trên 11 bộ kiểm thử web với OCCT cục bộ đạt 78, bỏ qua một bài cần dữ liệu ghế SpaceSift. Chạy lại 7 bài composer-draft sau khi thêm trường hợp đổi tab, tất cả đạt.
- TypeScript đạt khi chạy với `--incremental false`. ESLint không có lỗi, còn 16 cảnh báo.
- Dùng dữ liệu đèn mô phỏng để kiểm tra ID và dữ liệu hình học. Chưa thử trực quan trên desktop hay yêu cầu AI thật sửa bản vẽ gốc. Bản sửa không tự gộp các tab cũ.
