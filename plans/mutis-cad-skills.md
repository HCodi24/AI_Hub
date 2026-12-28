# Skill CAD gốc của MutiS

Mục tiêu là giúp AI lập và kiểm tra đề xuất thiết kế bằng bộ lệnh MutiS, Rust/OCCT và dự án .mscad. Phạm vi cập nhật gồm 24 tệp Markdown do Rust quản lý cho 23 chủ đề tham khảo và kiểm tra hình học cơ bản riêng của MutiS. Giữ ba giai đoạn và các bài nghiệm thu hiện có.

| Số | Tên | Hoàn thành khi | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Nền tảng và chọn skill | Cả hai lối vào dùng chung 6 skill nền tảng theo ngữ cảnh. Qua các ca chọn skill, dựng, đo, đổi tham số, lưu và mở lại ở mục 1. | partial | Skill v3, Rust 1.94.1, 12/12 bài liên quan đạt với bộ lọc như dưới. Xác nhận 24 tệp × 10 mục, chọn theo ý định, nạp trọn một skill và giữ nguyên bản tùy chỉnh. Tổng 24 tệp sau chọn mặc định 11.791/32.590 ký tự trong bài thử tổng hợp. Kết quả trước nâng cấp — Rust 1.94.1, `cargo test --offline --features native-step -- cad_ api::chat::skills features::addons::skills` đạt 11/11, kiểm bộ chọn 24 mục, ghi đè và bổ sung từ kho chung, hạn mức và cách ly dữ liệu. Node 24.15.0, OCCT tại 127.0.0.1:7878, MSCAD_LOCAL=1 và MUTIS_CAD_TEST_URL=http://127.0.0.1:7878. `node --test --test-concurrency=1 "web/scripts/test-*.mjs"` đạt 31/31. `web/scripts/test-ai-cad.mjs` xác nhận 4 skill chung + assemblies và standard-parts theo ngữ cảnh, prompt tấm 2766→4847 ký tự, bàn 2756→5304. Lệnh mẫu dựng lần đầu không lỗi, 0 lượt sửa. STEP 500×300×5, 4 lỗ Ø10 cách mép 20, 4 góc R15. Bàn 9 Part 1200×600×750→800, chân 775, mặt 775–800. Đạt hoàn tác, lưu/mở .mscad và khôi phục tab qua store. Build web và ESLint đạt, đã gỡ bundle phía web. Còn thiếu đối chiếu bật/tắt trên cùng AI thật qua cả hai giao diện, ghi số lần sửa và lỗi thực tế, xác nhận mở lại trực tiếp trên desktop. |
| 2 | Thiết kế cơ khí và bản vẽ | Thêm 5 skill cơ khí. Qua các ca lắp ghép, thiếu dữ liệu, kiểm tra va chạm, đồng bộ hình chiếu và xuất bản vẽ ở mục 2. | partial | Đã mở rộng 5 skill cơ khí lên v3 và kiểm thử chọn mục. Đã viết 5 hướng dẫn và kiểm tra từ khóa chọn trong Rust. Còn thiếu nghiệm thu cụm lắp, tải, dữ liệu thiếu và đối chiếu tệp PDF/DXF ở mục 2. |
| 3 | Gia công, mô phỏng và chuyển động | Thêm 7 skill chuyên ngành. Qua 7 ca chuyên ngành, kiểm tra giới hạn bộ xử lý và chạy lại các ca trước ở mục 3. | partial | 0.1.49, skill v3. Kiểm tra nhận diện, chọn skill và nội dung prompt cho 7 ca và ca kết hợp. Rust 13/13, web 33/33. Xem bảng, lệnh và phần còn thiếu ở mục 3. Chưa nghiệm thu phản hồi AI thật và toàn bộ ca thủ công giai đoạn 1–2. |

### Dùng skill trong backend

Yêu cầu áp dụng cho cả ba nhóm là viết đủ 10 mục bằng tiếng Anh cho từng skill. Bộ chọn Rust nạp quy tắc và kiểm tra cần thiết, bổ sung quy trình, công thức, ví dụ và cách sửa theo ngữ cảnh. Kiểm thử cả nội dung gửi thực tế, hạn mức và khả năng dùng skill tùy chỉnh.

- Nguồn tích hợp ở `src/features/addons/skills/cad/`. Bốn mục luôn nạp cho lượt CAD gốc. Các mục khác phụ thuộc từ khóa, tên và số Part. Rust chọn lại khi có lượt sửa. Giao thức gửi sang AI vẫn do web tạo.
- Muốn thay nội dung, đặt `SKILL.md` trong thư mục `skills/cad-assemblies/` bên dưới thư mục dữ liệu MutiS. Quy tắc chọn của mục gốc vẫn giữ nguyên. Để bổ sung riêng, đặt `skills/cad-workshop/SKILL.md` rồi thêm `/cad-workshop` vào cuối yêu cầu CAD. Chỉ dùng tài liệu tin cậy vì nội dung sẽ được đưa vào yêu cầu gửi nhà cung cấp AI.
- Danh mục đối chiếu từ [SOMA](https://github.com/Kai-Jungsthoefel/SOMA). Viết hướng dẫn riêng cho MutiS. Chủ đề CadQuery được ánh xạ sang lệnh gốc và chuyển đổi dữ liệu, môi trường Python sang chẩn đoán OCCT. Kiểm tra hình học cơ bản luôn nạp, phân tích va chạm nạp theo yêu cầu.

## 1. Nền tảng và chọn skill

- Luôn nạp trong yêu cầu CAD gốc bốn skill `design-workflow`, `mutis-commands`, `parametric`, `geometry-check`. Nội dung gồm đơn vị mm, dữ liệu cần hỏi, giả định được phép, cú pháp plate/edit/program, Sketch, các khối và lệnh được hỗ trợ, biểu thức, giới hạn lặp, tham chiếu và cách đối chiếu kích thước.
- Nạp `assemblies` khi có nhiều chi tiết, vị trí tương đối hay chuyển động. Nạp `standard-parts` khi có linh kiện tiêu chuẩn. Phân biệt dựng hình xấp xỉ với kích thước có nguồn xác nhận.
- Chuyển Markdown và bộ chọn sang src/features/addons/skills, cho phép tùy chỉnh qua kho skill chung. Rust bổ sung nội dung trước khi gửi nhà cung cấp. Web giữ giao thức CAD và không đóng gói bundle.json. Kiểm thử chọn theo ngữ cảnh, ghi đè, giới hạn và cách ly chat thường.
- Dùng cùng bộ chọn trong chat thường và AI CAD, kể cả lượt sửa. Kiểm tra nhận diện yêu cầu ở nativeCadRequest. Tách dữ liệu dự án khỏi chỉ dẫn. Không tự bật Soma. Giữ nguyên mã lượt CAD, xem trước, Áp dụng, hoàn tác và nút Mở lại bản vẽ.
- Kiểm thử đối chiếu khi bật và tắt skill với cùng đề bài và mô hình AI. Ghi skill đã chọn, độ dài prompt, số lần dựng lại, kết quả đo và lỗi. Không cắt mất yêu cầu hoặc dữ liệu dự án khi chạm giới hạn prompt.
- Nghiệm thu trên cả hai lối vào với tấm 500 × 300 × 5 mm có 4 lỗ Ø10 cách mép 20 mm, góc R15 và bàn 1200 × 600 × 750 mm gồm 9 chi tiết. Đo riêng lỗ, bo góc và kích thước bao. Đổi chiều cao bàn thành 800 mm, kiểm tra chân và mặt bàn, hoàn tác, lưu rồi mở lại .mscad. Đóng tab và mở lại từ chat. Thử thêm câu hỏi thông thường để xác nhận không nạp skill CAD.

## 2. Thiết kế cơ khí và bản vẽ

- `tolerances` phân biệt kích thước danh nghĩa, dung sai và khe hở. `joints` xử lý liên kết, lỗ, khoảng cách mép và khả năng lắp. `purchased-parts` ghi nguồn, mã linh kiện, kích thước lắp và dữ liệu còn thiếu.
- `strength` yêu cầu vật liệu, tải, gối đỡ, điều kiện làm việc và nêu giả định tính sơ bộ. `drawings` hướng dẫn hình chiếu, mặt cắt, kích thước, khung tên, PDF và DXF.
- Đối chiếu với công cụ lắp ráp, kiểm tra giao khối và `web/src/lib/cad/technical.ts`. Nếu thao tác chỉ có trên giao diện, chỉ rõ bước thủ công hoặc bổ sung lệnh có kiểm thử trước khi cho AI gọi.
- Nghiệm thu bằng một cụm trục, ổ và giá bắt vít có bản thông số đối chiếu. Thử khe hở đúng và trường hợp cố ý giao nhau. Bỏ mã ổ để kiểm tra AI hỏi lại. Yêu cầu bàn chịu tải 200 kg khi thiếu vật liệu và gối đỡ để kiểm tra AI không kết luận an toàn. Đổi kích thước mô hình, đối chiếu số đo trên bản vẽ và mở lại cả PDF lẫn DXF.

## 3. Gia công, mô phỏng và chuyển động

- `cnc` kiểm tra khả năng tiếp cận dao và bán kính góc trong. `laser` kiểm tra khe cắt và mộng. `plasma` kiểm tra lỗ nhỏ, cầu vật liệu và biến dạng nhiệt. `sheet-metal` kiểm tra bán kính uốn, khoảng tránh và dữ liệu trải phẳng.
- `3d-printing` phân biệt FDM, resin và bột, kiểm tra thành, hướng in, khe hở và lỗ thoát. `fem` chuẩn bị vật liệu, tải, điều kiện biên và tiêu chí kiểm tra lưới. `animation` mô tả khớp, trục quay, hành trình và va chạm.
- Nghiệm thu lần lượt bằng hốc phay góc vuông, mộng laser, tấm plasma có lỗ nhỏ, gá chữ L, vỏ in rỗng, dầm chịu tải và bản lề quay. Mỗi ca phải chọn đúng skill, nêu dữ liệu còn thiếu và phân biệt khuyến nghị với thao tác đã chạy. Thử một yêu cầu kết hợp nhiều quy trình và chạy lại toàn bộ ca giai đoạn 1–2.
- Lập bảng năng lực theo phiên bản. Chỉ báo đã mô phỏng, trải phẳng, xuất mã máy hoặc video khi có kết quả từ bộ xử lý tương ứng và đã kiểm chứng. Nếu thiếu bộ xử lý, ghi rõ giới hạn, đề xuất bước tiếp theo và tách việc xây dựng bộ xử lý thành công việc riêng. Không lấy tài liệu Markdown làm bằng chứng cho khả năng chạy mô phỏng.

### Đối chiếu MutiS 0.1.49 và skill v3 ngày 28/12/2026

Các ca dưới đây đã qua kiểm thử định tuyến và nội dung hướng dẫn trước khi gửi AI. Cột cuối ghi giới hạn của giao thức AI CAD theo `web/src/lib/cad/mscad.ts`, `web/src/lib/cad/cad-program.ts` và `src/api/router.rs`. Các kiểm tra chuyên ngành là đề xuất cần thực hiện riêng.

| Đề bài | Skill | Dữ liệu cần xác nhận | Giới hạn và bước tiếp theo |
|---|---|---|---|
| Hốc phay góc vuông | cnc | Đường kính, tầm với dao, đồ gá | Kiểm tra R trong ≥ D/2 cho dao phay trụ. Cần CAM kiểm tra đường dao và xuất mã máy. |
| Mộng laser | laser | Chiều dày đo được, khe cắt, độ rơ và bù CAM | Thử mẫu lắp, chỉ bù một lần. Chưa xuất mã máy. |
| Tấm plasma lỗ nhỏ | plasma | Vật liệu, chiều dày, khả năng đục lỗ | Đối chiếu bảng cắt và thử biến dạng nhiệt. Chưa mô phỏng nhiệt. |
| Gá chữ L | sheet-metal | Xác nhận có chấn, bán kính trong, chiều dày, hệ số K | Kiểm tra khoảng tránh và mẫu chấn. Chưa tự trải phẳng. |
| Vỏ in rỗng | 3d-printing, thêm resin-powder khi có resin | Công nghệ, thành, vật liệu, hướng in, đường thoát | Kiểm tra lớp in hoặc đường thoát trên phần mềm cắt lớp. Chưa chạy slicer. |
| Dầm chịu tải | fem, strength | Vật liệu, tải, gối đỡ, lưới | Cần bộ giải và kiểm tra hội tụ, phản lực trước khi kết luận. |
| Bản lề quay | animation, assemblies | Trục, phần cố định, giới hạn quay | Có kiểm tra giao khối từng tư thế. Chưa xác minh toàn hành trình hoặc xuất video. |
| Gá chữ L cắt laser rồi chấn | laser, sheet-metal | Khe cắt, vị trí uốn, dữ liệu chấn | Kiểm tra phôi và kích thước sau chấn riêng. |

- Rust 1.94.1, `cargo test --offline --features native-step -- cad_ api::chat::skills features::addons::skills` đạt 13/13. Đặt TEMP và TMP tại target. `src/api/chat/skills/tests.rs` kiểm tra prompt với dự án trống, mục thông số, xác minh, giới hạn và cảnh báo chưa chạy bộ xử lý. Có thêm ca vỏ resin.
- Node 24.15.0, MSCAD_LOCAL=1, MUTIS_CAD_TEST_URL=http://127.0.0.1:7878, `node --test --test-concurrency=1 "web/scripts/test-*.mjs"` đạt 33/33, không bỏ qua. `web/scripts/test-ai-cad.mjs` kiểm tra chat, tấm và bàn qua OCCT. `web/scripts/test-assembly.mjs` kiểm tra liên kết, hình chiếu, mặt cắt, DXF và cấu trúc PDF.
- Còn thiếu chạy AI thật trên cả hai lối vào, ghi câu hỏi về dữ liệu thiếu, lỗi và lượt sửa, so sánh bật/tắt skill, kiểm tra lại tab trên desktop, cụm trục theo bản thông số, va chạm, tải 200 kg, mở và đối chiếu PDF/DXF. Nếu cần CAM, trải phẳng, cắt lớp, FEM hoặc dựng video, lập công việc riêng cho từng bộ xử lý.

## Cách ghi nhận

Mỗi giai đoạn lưu lệnh kiểm thử, kết quả thực tế, phiên bản và đường dẫn bằng chứng vào dòng tương ứng. Dùng partial nếu còn ca chưa chạy hoặc chưa đạt, kể cả khi chỉ mới thử bằng dữ liệu giả lập. Chỉ chuyển sang done sau khi đã kiểm tra đủ tiêu chí.
