# Minh họa trong chat

Kiến trúc đã chọn: backend hướng dẫn AI. Trình duyệt lọc SVG khi hình vào vùng nhìn thấy, chạy Canvas cách ly và tạo PNG khi tải. Gỡ API SVG và roxmltree.

| # | Giai đoạn | Tiêu chí hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Khảo sát | Xác định nơi hiển thị và chỉ dẫn AI | done | message-text.tsx → MarkdownView, src/core/rule/diagrams.rs |
| 2 | Tích hợp | SVG, Canvas, JS cách ly, thu gọn, phóng to, tải hình và hướng dẫn AI | partial | visuals.ts dùng IntersectionObserver, DOMPurify, cache 12 hình và xuất PNG theo yêu cầu. Đã gỡ API SVG và roxmltree, giữ diagrams.rs. Chưa thử thao tác trên trình duyệt. |
| 3 | Xác minh | Kiểm thử hành vi và chạy build, test theo CI | partial | Không thấy workflow CI. npm run build và cargo build --offline --bin ai-hub đạt. node --test scripts/*.test.cjs đạt 77/77, cargo test --offline --bin ai-hub api::chat::handler đạt 26, bỏ qua 2 SpaceSift. Test SVG mô phỏng DOMPurify. Còn thử phản hồi AI, hiển thị khi cuộn, Canvas, thu phóng và tải ảnh trên trình duyệt. |
