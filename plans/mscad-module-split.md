# Tách bảy tệp MSCAD

| Mục | Tên | Tiêu chí hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Rust | native_step, session, compiler, construction dùng thư mục có mod.rs, giữ API | done | Bốn mod.rs lần lượt 250, 248, 258, 93 dòng. Các điểm gọi biên dịch được. Rust CAD 71 đạt, 6 bỏ qua tại target/split-native-2.log. |
| 2 | OCCT | Tách step.cpp theo nghiệp vụ, giữ giao diện C và build | done | native/step.cpp còn 137 dòng. Ghép nội dung mesh, receiver, fit, travel, contacts theo thứ tự include khớp mã C++ cũ khi bỏ khoảng trắng. Đã biên dịch native-step. |
| 3 | Web | Tách mscad.ts và cad-program.ts, cập nhật các đường dẫn | done | Hai index.ts giữ đủ 31 và 13 tên xuất. Đã đổi đường dẫn trực tiếp trong script và kiểm thử Rust. TypeScript đạt. |
| 4 | Kiểm thử chung | Sau khi tách cả bảy tệp, kiểm tra Rust mặc định, CAD với OCCT, TypeScript và kiểm thử Web liên quan | done | Cargo 1.94.1, cargo check --tests đạt (cảnh báo panel_offset cũ). Rust CAD native-step 71 đạt, 6 bỏ qua. Node 24.15.0, typecheck đạt, Web độc lập 98 đạt và 23 bỏ qua. Chạy tích hợp web_client_native với MSCAD_PROJECTOR đạt 65/65, có trùng bài Web. Xem target/split-check-final.log, split-cad-final.log, split-web.log, split-web-extra.log và split-integration-projector.log trong target/. |
