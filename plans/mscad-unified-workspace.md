# Dọn trang demo và hợp nhất không gian MSCAD

| Số | Giai đoạn | Điều kiện nghiệm thu | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Dọn trang dư | Bỏ hai demo token và thư mục khỏi nguồn và bản xuất web. Trang chat cũ chuyển về trang chính, giữ tham số và phần sau dấu #. Giữ thành phần thật và trang preview. | done | Đã xóa bốn tệp demo cục bộ bị Git bỏ qua. Hai thành phần thật vẫn còn. Kiểm thử legacy-chat.test.cjs đạt cả ba dạng URL. Build thành công, web/out chỉ có HTML trang chính, chat chuyển hướng, preview và 404. |
| 2 | Hợp nhất MSCAD | Bản vẽ trống, mở tệp, AI và xem từng chi tiết dùng chung khung 3D. Có thể thêm Sketch, chi tiết và dừng AI. Không lưu hoặc xuất mô hình xem trước. Giữ thư viện, trình Sketch và bản vẽ kỹ thuật. | done | reply-preview.test.cjs kiểm tra công cụ bản trống, mở lại từ thư viện, dựng tám chi tiết, khóa lưu và xuất bản tạm. Mô phỏng bộ xem tạo một lần, trở về bản gốc khi dừng và bỏ qua chi tiết đến muộn. Đã rà các nhánh SketchEditor và TechnicalSheet. |

Ngày 29/12/2026, 84/84 kiểm thử web đạt, gồm cả dựng, lưu và mở lại qua OCCT cục bộ. TypeScript và build đạt. ESLint có 16 cảnh báo, 0 lỗi. Chưa kiểm tra trực quan trên ứng dụng desktop.
