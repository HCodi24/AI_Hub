# MSCAD — Chẩn đoán và phục hồi khi dựng hình thất bại

Mục tiêu là để người dùng vẫn xem được các chi tiết hợp lệ khi một phần của mô hình lỗi. AI nhận đủ thông tin để sửa đúng phần bị lỗi. Mọi thay đổi hình học phải kiểm chứng được và có thể hoàn tác.

## Theo dõi triển khai

| Số | Giai đoạn | Điều kiện hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Truyền lỗi từ C++ qua Rust đến AI | Phân biệt được lỗi liên kết, biên hở, biên chạm, đùn và khối không hợp lệ. Giao diện và AI nhận cùng mã lỗi, chi tiết, bước và dữ liệu định vị có sẵn. Kiểm thử được cả phản hồi cũ. | done | 29/12/2026 — `primitive_reports_native_diagnostics` kiểm tra HTTP 422, JSON, số bước và lỗi đùn trong C++. `test-cad-program.mjs` đối chiếu lỗi giao diện với yêu cầu sửa và kiểm tra phản hồi cũ. Rust 30 đạt, 2 bỏ qua. Web 52/52 đạt. Chi tiết ở mục 1. |
| 2 | Kiểm tra hình học trước khi dựng | Backend chặn đúng các mẫu Sketch sai và liên kết sai trước phép dựng tương ứng. Mẫu hợp lệ có lỗ, cung tròn, mặt cố định và biên mở được phép vẫn dựng được. | done | 29/12/2026 — `primitive_rejects_bad_inputs_before_occt` kiểm tra 10 đầu vào sai. `preflight_checks_contours_and_edge_targets` kiểm tra 7 mẫu sai và 6 mẫu hợp lệ. Rust 32 đạt, 2 bỏ qua. Web 52/52 đạt. Chi tiết ở mục 2. |
| 3 | Tự sửa trong dung sai | Chỉ áp dụng sửa đổi an toàn trên bản sao, có ghi nhận thay đổi. Kiểm tra các trường hợp dưới, tại và trên ngưỡng, chạy lại không phát sinh thay đổi mới. Giữ nguyên kích thước, ràng buộc và các khe chủ ý. | todo | Chưa có kết quả kiểm thử. |
| 4 | Dựng và sửa từng chi tiết | Khi một chi tiết lỗi, phần độc lập vẫn hiển thị. Phần phụ thuộc được đánh dấu chờ. Sửa xong chỉ dựng lại phần bị ảnh hưởng. Kiểm tra lưu, mở lại, hoàn tác và xuất khi bản vẽ chưa đủ. | todo | Chưa có kết quả kiểm thử. |
| 5 | Giới hạn lượt AI tự sửa | Tối đa 3 lượt sửa sau lần dựng đầu cho mỗi yêu cầu. Dừng khi thành công, không tiến triển, bị hủy hoặc gặp lỗi dịch vụ. Mở lại không tự gửi thêm. Kiểm tra AI không thay đổi phần ngoài phạm vi. | todo | Chưa có kết quả kiểm thử. |
| 6 | Lưu chẩn đoán và kiểm thử hồi quy | Có thể tái hiện lỗi từ dữ liệu phiên đã lưu, đối chiếu từng lượt sửa và chạy bộ hồi quy từ Sketch đến hiển thị. Xác nhận xóa bản vẽ cũng dọn chẩn đoán tương ứng. | todo | Chưa có kết quả kiểm thử. |

Cập nhật từng dòng sau khi làm việc. Dùng `partial` và ghi phần còn thiếu nếu chưa kiểm tra hết. Chỉ chuyển sang `done` khi đã ghi tên bài thử, kết quả và bằng chứng đối chiếu. Viết kiểm thử cùng từng thay đổi, sau đó gom thành bộ hồi quy ở giai đoạn 6.

## Cách triển khai và nghiệm thu

### 1. Giữ nguyên nguyên nhân lỗi qua từng lớp

- Theo đường đi từ `native/modeling/features.hxx` và `native/step.cpp` đến `src/api/cad/native_step.rs`, `web/src/lib/cad/mscad.ts` và `web/src/lib/cad/cad-program.ts`. Hiện backend trả số bước qua `x-failed-feature`. Kiểm tra liên kết mặt có thể dừng ngay tại giao diện.
- Bổ sung mã lỗi ổn định và nơi phát sinh. Gắn ID chi tiết, Sketch, bước tính từ 1, thao tác và ID cạnh khi xác định được. Chỉ trả độ lệch theo mm khi đo được. Giữ tiêu đề HTTP cũ cho máy khách cũ. Nếu OCCT không cung cấp nguyên nhân, báo rõ bước thất bại và nguyên nhân chưa xác định.
- Dùng hai ca riêng để kiểm tra liên kết mặt sai và đùn biên hở. Đối chiếu dữ liệu tại mỗi lớp, thông báo tiếng Việt và nội dung thực sự gửi cho AI.

**Kết quả giai đoạn 1 ngày 29/12/2026**

- Rust 1.94.1, `cargo test --offline --features native-step --bin ai-hub api::cad:: -- --test-threads=1` đạt 30, bỏ qua đo hiệu năng STEP và xếp cửa sổ thật. Bài `primitive_reports_native_diagnostics` gọi trực tiếp hàm xử lý API với OCCT. Mẫu đùn một đoạn thẳng trả `OPEN_PROFILE`, bước 1, Sketch 1, biên 1. Hai hình chữ nhật chạm nhau trả `CONTOURS_TOUCH`, biên 2 và 1. Phép giao rỗng trả `INVALID_SOLID` ở bước 2. Mẫu ép chiều dài đùn bằng 0 sau lớp kiểm tra Rust xác nhận C++ trả `EXTRUDE_FAILED` trước khi gọi OCCT.
- Node 24.15.0, `node --test --test-concurrency=1 web/scripts/test-cad-program.mjs web/scripts/test-ai-cad.mjs web/scripts/test-mscad.mjs web/scripts/test-sketch.mjs` đạt 52/52 với `MSCAD_LOCAL=1` và `MUTIS_CAD_TEST_URL=http://127.0.0.1:7878`. Máy chủ đang chạy trả HTTP 422, `x-failed-feature: 1` và thân rỗng cho biên hở. Giao diện giữ số bước và dùng `UNKNOWN` khi thiếu nguyên nhân.
- Bài `CAD repair receives the same failed feature, sketch and location as the editor` dùng phản hồi JSON mô phỏng theo cấu trúc đã kiểm tra ở Rust. Liên kết sai trả `INVALID_SUPPORT` tại bước 2 trước khi gọi API. Bài thử đối chiếu thông báo tiếng Việt, dữ liệu định vị và nội dung `cadPrompt` gửi đi. Chưa gọi mô hình AI thật, chưa triển khai backend mới lên ứng dụng và chưa phát lại phiên hộp nuôi cua.
- TypeScript đạt. ESLint có 16 cảnh báo, 0 lỗi. Cần build giao diện và build lại backend có OCCT Native rồi khởi động lại để dùng phản hồi mới.

### 2. Kiểm tra theo loại thao tác

- Dùng chung quy tắc ở backend cho yêu cầu từ giao diện và AI. Kiểm tra tham chiếu Sketch, mặt hỗ trợ, hướng pháp tuyến, kiểu thao tác và thông số đùn. Giữ kiểm tra sớm ở giao diện để phản hồi nhanh.
- Với biên tạo mặt, kiểm tra cạnh dài bằng 0, cạnh trùng, biên hở, tự giao, cung cắt đoạn thẳng, lỗ chạm hoặc nằm ngoài biên. Phân biệt lỗ với các vùng độc lập theo quy tắc của thao tác. Không bắt đường dẫn quét phải khép kín.
- Đối với bo góc, kiểm tra bán kính và cạnh đích trước khi bo. Để OCCT kiểm tra khả năng dựng thực tế trên khối. Mỗi mẫu sai phải có mẫu hợp lệ gần tương ứng để phát hiện trường hợp chặn nhầm.

**Kết quả giai đoạn 2 ngày 29/12/2026**

- `cargo test --offline --features native-step --bin ai-hub api::cad:: -- --test-threads=1` đạt 32 bài, bỏ qua đo hiệu năng STEP và xếp cửa sổ thật. Bài `primitive_rejects_bad_inputs_before_occt` gọi hàm xử lý API, xác nhận HTTP 422, nguồn `validation`, bước, mã lỗi và chỉ số nét gốc. Các mẫu gồm pháp tuyến sai, cạnh dài bằng 0, thiếu Sketch, chiều dài đùn bằng 0, sai thứ tự lệnh, liên kết sai, bán kính và tổ hợp mặt chọn cạnh sai.
- `preflight_checks_contours_and_edge_targets` chạy qua OCCT Native. Đã chặn nét đi ngược trùng cạnh, đường gấp khúc tự cắt, cung cắt đoạn thẳng, lỗ chạm biên, cạnh bo không tồn tại và vùng cắt ngoài vật liệu kể cả khoảng trống giữa hai khối. Đã dựng được cung không cắt, lỗ ở trong biên, bo đúng cạnh, cắt trên mặt cố định và các vùng đùn rời nhau. `feature_geometry` và `contours_make_holes_and_separate_bodies` xác nhận liên kết hợp lệ, khung bo tròn, tấm nhiều lỗ và đường quét hở.
- `node --test --test-concurrency=1 web/scripts/test-cad-program.mjs web/scripts/test-ai-cad.mjs web/scripts/test-mscad.mjs web/scripts/test-sketch.mjs` đạt 52/52 với `MSCAD_LOCAL=1` và `MUTIS_CAD_TEST_URL=http://127.0.0.1:7878`. Các bài web dùng máy chủ đang chạy cho hồi quy và phản hồi mô phỏng cho mã lỗi mới. Bản backend mới được kiểm tra trong bộ thử Rust. TypeScript đạt, ESLint 0 lỗi và 16 cảnh báo.
- Trường hợp tiếp xúc chưa xác định được lượng vật liệu bị cắt vẫn do OCCT và phép so sánh thể tích toàn bước quyết định. Không tự sửa hình học ở giai đoạn này. Chưa phát lại phiên hộp nuôi cua gốc hay triển khai bản mới lên ứng dụng.

### 3. Sửa có thể kiểm chứng

- Xác định ngưỡng từ dung sai hình học hiện có và đơn vị của mô hình. Ghi lại giá trị dùng trong kiểm thử. Khi chưa xác định được dung sai an toàn, giữ dữ liệu gốc và báo lỗi.
- Ưu tiên sắp thứ tự cạnh, chuẩn hóa hướng vòng và loại cạnh trùng hoàn toàn nếu không còn tham chiếu bị ảnh hưởng. Chỉ nối đầu mút khi có duy nhất một cách ghép hợp lệ trong dung sai và không phá ràng buộc. Không tự đổi bán kính, độ dày hay kích thước danh nghĩa.
- Chạy lại kiểm tra giai đoạn 2 và kiểm tra khối sau dựng. So sánh ràng buộc, số lỗ, kích thước và độ dịch chuyển. Nếu không chứng minh được tính an toàn, bỏ bản sửa. Lưu nội dung trước và sau để hoàn tác.

### 4. Giữ các phần đã dựng thành công

- Tách kết quả theo ID trong `web/src/components/features/cad-editor/ai-cad-pane.tsx`. Theo dõi Sketch dùng chung, liên kết lắp ráp và các tham chiếu giữa chi tiết. Phân biệt đã dựng, lỗi trực tiếp và chờ chi tiết khác. Phát hiện vòng phụ thuộc.
- Dùng lại khối khi đầu vào và phụ thuộc không đổi. Không hiển thị khối cũ như kết quả mới. Giữ bản hoàn chỉnh gần nhất và bản nháp riêng. Đề xuất chặn xuất toàn bộ khi còn thiếu chi tiết và liệt kê phần chưa dựng.
- Thử mô hình gồm đáy, hai thành, viền sau và một chi tiết gắn vào viền. Cho viền lỗi, kiểm tra ba khối độc lập vẫn hiện và chi tiết gắn vào viền đang chờ. Sau khi sửa, đếm đúng hai lần dựng lại. Thử thêm trường hợp thay đổi Sketch dùng chung.

### 5. Cho AI sửa đúng phạm vi

- Thay yêu cầu viết lại toàn bộ chương trình bằng sửa theo ID. Gửi lỗi có cấu trúc, hình học cần thiết và tham chiếu liên quan. Kiểm tra bản sửa thuộc đúng phiên và phiên bản bản vẽ. Từ chối thay đổi ngoài phạm vi trước khi áp dụng.
- Đồng bộ bộ đếm giữa `ai-cad-pane.tsx`, `cad-program.ts`, `ai-cad.ts` và dữ liệu phiên. Dừng sớm nếu cùng chi tiết, bước, mã lỗi và vị trí lặp lại mà sai số hoặc số lỗi không giảm. Khi không đo được tiến triển, dừng khi lỗi tương tự lặp lại. Tách lượt xem ảnh khỏi lượt sửa.
- Thử thành công ngay, sửa thành công ở lượt 3, lỗi lặp ở lượt 2, lỗi khác nhau đến hết hạn mức, hủy giữa lượt, chuyển bản vẽ và mở lại. Xác nhận không có lượt sửa thứ 4, không ghi đè chỉnh sửa mới và không gửi lại khi mất kết nối.

### 6. Tái hiện được lỗi theo phiên

- Lưu theo mã bản vẽ, phiên, phiên bản và lượt thử trong phạm vi lưu trữ CAD. Ghi lệnh tối thiểu đủ tái hiện, Sketch liên quan, phiên bản bộ dựng, dung sai, mã lỗi, thay đổi và kết quả. Giới hạn dung lượng và thời gian lưu. Không lưu khóa truy cập, toàn bộ chat hoặc ảnh không cần thiết.
- Phát lại trong môi trường thử độc lập, không gọi AI thật. So sánh mã lỗi, bước, chi tiết, số khối và kích thước trước và sau sửa. Kiểm tra xóa bản vẽ, phiên khác và tình huống gặp lỗi khi ghi nhật ký.
- Dùng hai mẫu hồi quy mô phỏng hộp nuôi cua gồm liên kết mặt không hợp lệ và viền sau lỗi ở bước đùn đầu tiên. Chưa có lệnh gốc của phiên để kết luận nguyên nhân. Nếu lấy được dữ liệu gốc, thêm ca phát lại riêng và ghi rõ kết quả. Không dùng kết quả mô phỏng để xác nhận đã sửa phiên thật.

## Thứ tự tích hợp

Thực hiện từ 1 đến 6. Dùng mã lỗi của giai đoạn 1 xuyên suốt các bước sau. Giai đoạn 3 chỉ bật cho loại sửa đã qua kiểm thử. Giai đoạn 4 phải bảo toàn bản vẽ trước khi bật vòng sửa nhiều lượt ở giai đoạn 5. Khi nghiệm thu cuối, ghi riêng kết quả kiểm thử backend có OCCT Native, giao diện và phát lại phiên.
