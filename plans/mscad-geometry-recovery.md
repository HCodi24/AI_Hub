# MSCAD — Chẩn đoán và phục hồi khi dựng hình thất bại

Mục tiêu là để người dùng vẫn xem được các chi tiết hợp lệ khi một phần của mô hình lỗi. AI nhận đủ thông tin để sửa đúng phần bị lỗi. Mọi thay đổi hình học phải kiểm chứng được và có thể hoàn tác.

## P0 — Phục hồi vỏ máy chiếu

| Số | Giai đoạn | Điều kiện hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| P0.1 | Giữ hình học | Hiện phần dựng được trước lỗi, vẫn chặn xuất bản lỗi | done | AI CAD đưa bản tạm vào luồng xem trực tiếp, tách khỏi items/cache xuất. Máy chiếu xem đến bước 6. Kiểm thử sloping housing và reply-preview. |
| P0.2 | Sửa dao cắt | Dùng nearest, giữ rãnh đúng và kiểm chứng bằng OCCT trên mẫu máy chiếu | done | Rãnh chữ nhật nông ở bước cuối, không ràng buộc. OCCT 41/41, thể tích vỏ sau mở lại 2346584,278 mm³. target/projector/p0/views.png và project.json. 62/62 kiểm thử tuần tự. |
| P0.3 | Đưa xử lý về BE | API tự phục hồi, trả thay đổi đã kiểm chứng và bản xem tạm khi cần, FE chỉ nhận kết quả | done | Rust project_build/recovery.rs xử lý repair và preview. Một POST build-project dựng 41/41 chi tiết. target/projector/p0-confirm.log (64/64), p0-rust.log (65 đạt, 5 bỏ qua), reply-preview 15/15. |

## P1 — Lệnh dựng và phục hồi ở BE

| Số | Giai đoạn | Điều kiện hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| P1.1 | Phân loại lỗi | BE chỉ bỏ qua trang trí tùy chọn an toàn, cảnh báo và giữ lỗi chức năng | done | cosmetic_cut_requires_explicit_opt_in_and_no_functional_links và kiểm thử lưu/mở cảnh báo trong target/p1-web.log (65 đạt). Chỉ rãnh chữ nhật đơn, cuối, cố định ≤1 mm, không ràng buộc. |
| P1.2 | Lệnh gọn | BE biên dịch cụm lỗ, khe lặp và đối xứng, kiểm tra giới hạn | done | compact_panel_parameters_and_limits kiểm tra thay tham số, lặp so le, đối xứng, giới hạn 1000. Mẫu 18 lỗ và 2 khe. Chưa đo token Astra mới. |
| P1.3 | Biên dạng | BE tạo góc bo thật với kích thước tham số, kiểm chứng OCCT | done | compact_panel_native_volume so thể tích tấm 100 × 60 × 5 R8 với công thức, sai số dưới 0,00001 mm³. target/p1-rust.log (68 đạt, 5 bỏ qua). |

## P2 — SpaceSift và benchmark máy chiếu

| Số | Giai đoạn | Điều kiện hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| P2.1 | Độ sâu | BE phân tích lưới 8×8, 16×16 và vùng ảnh, kiểm thử dữ liệu thật và thiếu | done | `spacesift` 13 đạt, 4 bỏ qua. Chạy riêng `projector_depth_evidence` đạt với 4 ảnh trong 8,70 s. Có 207, 216, 199, 235 ô đủ ổn định trên 256, mỗi ảnh 3 vùng 4×4. Xem `target/projector/p2/hints.txt`. |
| P2.2 | Benchmark | Chạy ba luồng Astra 6.3 Medium với bốn ảnh và prompt cũ, bật phục hồi, đối chiếu ảnh, kích thước, token và thời gian | done | Đã đo 3 lượt trong `target/projector/p2/stats.json`, `comparison.png`, `evidence.zip`. MSCAD + SpaceSift 74/74, 33.215 token, 252,47 s, 200 × 132,30 × 143,10 mm. MSCAD 49/51, 29.018 token, 284,92 s, 200 × 136,80 × 145,80 mm, CUT_NO_EFFECT ở núm lấy nét và chân đỡ. SOMA 25.969 token, 179,18 s đến lỗi 0xC0000005, không có kích thước gốc. Chỉ bản chẩn đoán bỏ fillet 0,62 mm dòng 430 mới dựng được 200 × 133,09 × 144,12 mm. |

Mỗi luồng dùng một lượt Codex CLI Astra 6.3 Medium, cùng bốn ảnh và câu lệnh trong `target/projector/p2/run.py`. Hai lượt MSCAD bật phục hồi BE, không gọi AI sửa tiếp. Thời gian cộng tiền xử lý, sinh mã và dựng, không gồm xuất ảnh. SOMA dùng thời gian của lần dựng lại cùng mã khi không còn tranh khóa. Máy đồng thời biên dịch Rust trong lượt MSCAD. Chỉ chiều rộng 200 mm có chuẩn đối chiếu. Số chi tiết do từng chương trình tự chia.

## P3 — Giảm token đầu ra MSCAD

| Mục | Tên | Tiêu chí | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| P3.1 | Primitive | Rust dựng box, cylinder, ring thành chi tiết chỉnh sửa được | done | primitive_native_volumes xác nhận 5 thể tích OCCT và liên kết Sketch riêng. |
| P3.2 | Repeat | Lặp có chỉ số, tham số và giới hạn | done | primitive_bindings_and_limits đổi R, kiểm tra i và chặn 101 bản sao. |
| P3.3 | Template | Dùng lại mẫu và ghi đè thuộc tính | done | Kiểm thử ghi đè depth, từ chối mẫu thiếu. Bản đo dùng 7 mẫu gồm 2 mẫu màu. |
| P3.4 | Plane | Dùng mặt phẳng mặc định và cho phép ghi đè | done | Kiểm tra XZ mặc định, YZ ghi đè và offset. Rust CAD 71 đạt, 6 bỏ qua trong target/p3-cad.log. |
| P3.5 | Benchmark | Chỉ đo MSCAD + SpaceSift với ảnh P2, so token, thời gian và hình học. Mục tiêu 5.000–7.000 token ra | done | Astra 6.3 Medium, 1 lượt, dùng lại hints.txt P2. 22.145 vào (12.288 cache), 5.360 ra (giảm 53,4%), sinh 116,04 s, dựng 8,21 s. 89/89 STEP, 200 × 137,18 × 146,79 mm, mặt sau phẳng hơn P2. Xem target/projector/p3/stats.json và space/replay/Projector-P3.mscad. |

## Theo dõi triển khai

| Số | Giai đoạn | Điều kiện hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Truyền lỗi từ C++ qua Rust đến AI | Phân biệt được lỗi liên kết, biên hở, biên chạm, đùn và khối không hợp lệ. Giao diện và AI nhận cùng mã lỗi, chi tiết, bước và dữ liệu định vị có sẵn. Kiểm thử được cả phản hồi cũ. | done | 29/12/2026 — `primitive_reports_native_diagnostics` kiểm tra HTTP 422, JSON, số bước và lỗi đùn trong C++. `test-cad-program.mjs` đối chiếu lỗi giao diện với yêu cầu sửa và kiểm tra phản hồi cũ. Rust 30 đạt, 2 bỏ qua. Web 52/52 đạt. Chi tiết ở mục 1. |
| 2 | Kiểm tra hình học trước khi dựng | Backend chặn đúng các mẫu Sketch sai và liên kết sai trước phép dựng tương ứng. Mẫu hợp lệ có lỗ, cung tròn, mặt cố định và biên mở được phép vẫn dựng được. | done | 29/12/2026 — `primitive_rejects_bad_inputs_before_occt` kiểm tra 10 đầu vào sai. `preflight_checks_contours_and_edge_targets` kiểm tra 7 mẫu sai và 6 mẫu hợp lệ. Rust 32 đạt, 2 bỏ qua. Web 52/52 đạt. Chi tiết ở mục 2. |
| 3 | Tự sửa trong dung sai | Chỉ áp dụng sửa đổi an toàn trên bản sao, có ghi nhận thay đổi. Kiểm tra các trường hợp dưới, tại và trên ngưỡng, chạy lại không phát sinh thay đổi mới. Giữ nguyên kích thước, ràng buộc và các khe chủ ý. | done | 29/12/2026 — `repair_candidates_preserve_geometry_and_require_a_valid_rebuild` và `test-mscad.mjs` đạt. Dung sai 0,000001 mm. Rust 33 đạt, 2 bỏ qua. Web 53/53 đạt. Phạm vi và bằng chứng ở mục 3. |
| 4 | Dựng và sửa từng chi tiết | Khi một chi tiết lỗi, phần độc lập vẫn hiển thị. Phần phụ thuộc được đánh dấu chờ. Sửa xong chỉ dựng lại phần bị ảnh hưởng. Kiểm tra lưu, mở lại, hoàn tác và xuất khi bản vẽ chưa đủ. | done | 29/12/2026 — `test-mscad.mjs` dựng 3/5 khối, một lỗi và một chờ. Sửa viền chỉ gọi dựng lại viền và gá. `cad_session_api` và `reply-preview.test.cjs` xác nhận lưu, mở lại, hoàn tác và chặn áp dụng sớm. Rust 33 đạt, 2 bỏ qua. Web 69/69 đạt. |
| 5 | Giới hạn lượt AI tự sửa | Tối đa 3 lượt sửa sau lần dựng đầu cho mỗi yêu cầu. Dừng khi thành công, không tiến triển, bị hủy hoặc gặp lỗi dịch vụ. Mở lại không tự gửi thêm. Kiểm tra AI không thay đổi phần ngoài phạm vi. | done | 29/12/2026 — `cad_session_api` kiểm tra thứ tự, lượt trùng, lượt 4, mở lại và phiên bản cũ. `test-cad-program.mjs` và `reply-preview.test.cjs` kiểm tra phạm vi, tiến triển, hủy, đổi tab và mất kết nối. Rust 33 đạt, 2 bỏ qua. Web 71/71 đạt. |
| 6 | Lưu chẩn đoán và kiểm thử hồi quy | Có thể tái hiện lỗi từ dữ liệu phiên đã lưu, đối chiếu từng lượt sửa và chạy bộ hồi quy từ Sketch đến hiển thị. Xác nhận xóa bản vẽ cũng dọn chẩn đoán tương ứng. | done | 29/12/2026 — `cad_session_api` ghi tệp thật, phát lại bằng Node và kiểm tra xóa liên phiên. `test-cad-trace.mjs` kiểm tra hai mẫu khay, sửa khe hở, giải mã lưới và hình chiếu. Rust 33 đạt, 2 bỏ qua. Web 76/76 đạt. Chi tiết ở mục 6. |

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

**Kết quả giai đoạn 3 ngày 29/12/2026**

- Ngưỡng dịch đầu mút tối đa là 0,000001 mm, lấy từ mức kiểm tra biên OCCT và sai số ràng buộc của bộ giải. Khi dựng thất bại vì biên hở, nét rời hoặc cạnh trùng, Rust có thể kèm một phương án sửa trong phản hồi 422. Chỉ áp dụng cho một vòng đoạn thẳng, có thể kèm lỗ tròn nằm hẳn bên trong, dùng để đùn, cắt, cộng hoặc lấy phần chung. Sắp lại cạnh, chuẩn hóa chiều vòng và chỉ bỏ đoạn trùng chính xác. Phải có đúng một cách ghép từng đầu mút, không thay đổi hộp bao 2D và không dịch tâm hoặc đổi bán kính lỗ.
- Bỏ qua Sketch dùng chung, có ràng buộc, liên kết tham số, đường tham chiếu, nét phụ, lưới nhân bản, rãnh, cung, nhiều vòng đoạn thẳng, đường quét và tiết diện loft. Nếu không xác định được cách ghép an toàn, giữ lỗi gốc. Chỉ thử lại một lần trên bản sao qua bước kiểm tra giai đoạn 2 và dựng OCCT toàn chi tiết. Chỉ nhận kết quả có thể tích dương. Mở lại, xuất và hoàn tác không tự sửa. Thông báo ghi tên Sketch và thay đổi. Lịch sử lưu dự án trước và sau cùng thao tác, nên hoàn tác lệnh AI trở về dự án trước lệnh.
- `cargo test --offline --features native-step --bin ai-hub api::cad:: -- --test-threads=1` đạt 33, bỏ qua đo hiệu năng STEP và xếp cửa sổ thật. Bài `repair_candidates_preserve_geometry_and_require_a_valid_rebuild` kiểm tra khe 0,0000005 và 0,000001 mm được nối, khe 0,00000101 mm không được nối. So sánh sáu tọa độ hộp bao và thể tích với mẫu 20 × 10 × 5 mm có một lỗ bán kính 2 mm. Xác nhận sửa lại không phát sinh thay đổi, loại cạnh trùng, giữ khe rãnh, từ chối ghép mơ hồ và chặn biên tự cắt khi thử dựng.
- `node --test --test-concurrency=1 web/scripts/test-cad-program.mjs web/scripts/test-ai-cad.mjs web/scripts/test-mscad.mjs web/scripts/test-sketch.mjs` đạt 53/53 với `MSCAD_LOCAL=1` và `MUTIS_CAD_TEST_URL=http://127.0.0.1:7878`. Bài `repair is verified once, stays reversible and never changes shared or bound sketches` mô phỏng phản hồi mới, kiểm tra khôi phục sau tuần tự hóa, hoàn tác, làm lại, giữ bản gốc khi thử dựng thất bại và bỏ qua Sketch có tham chiếu. TypeScript đạt, ESLint 0 lỗi và 16 cảnh báo. Chưa kiểm tra trực tiếp trên ứng dụng đã triển khai bản mới hoặc phiên hộp nuôi cua gốc.

### 4. Giữ các phần đã dựng thành công

- Tách kết quả theo ID trong `web/src/components/features/cad-editor/ai-cad-pane.tsx`. Theo dõi Sketch dùng chung, liên kết lắp ráp và các tham chiếu giữa chi tiết. Phân biệt đã dựng, lỗi trực tiếp và chờ chi tiết khác. Phát hiện vòng phụ thuộc.
- Dùng lại khối khi đầu vào và phụ thuộc không đổi. Không hiển thị khối cũ như kết quả mới. Giữ bản hoàn chỉnh gần nhất và bản nháp riêng. Đề xuất chặn xuất toàn bộ khi còn thiếu chi tiết và liệt kê phần chưa dựng.
- Thử mô hình gồm đáy, hai thành, viền sau và một chi tiết gắn vào viền. Cho viền lỗi, kiểm tra ba khối độc lập vẫn hiện và chi tiết gắn vào viền đang chờ. Sau khi sửa, đếm đúng hai lần dựng lại. Thử thêm trường hợp thay đổi Sketch dùng chung.

**Kết quả giai đoạn 4 ngày 29/12/2026**

- `buildProject` dựng theo liên kết cha trước con và trả về các khối hợp lệ theo thứ tự tài liệu. Mỗi ID có kết quả riêng. Khóa bộ nhớ đệm tính cả dữ liệu Sketch và các chi tiết chuẩn trong chuỗi lắp ráp. Bản nháp chưa hoàn chỉnh được lưu riêng trong phiên CAD, có lịch sử hoàn tác và làm lại. Bỏ bản nháp sẽ quay về bản đã lưu. Giữ nguyên tệp đã xuất.
- `test-mscad.mjs` chạy với OCCT tại 127.0.0.1:7878. Khi bo viền sau thất bại, đáy và hai thành vẫn hiện trong danh sách khối dựng được, gá chờ viền. Kết quả cũ của viền và gá bị loại, đóng gói .mscad bị từ chối. Sau khi sửa, chỉ gọi API hai lần cho viền và gá. Thay đổi hình học viền nhưng giữ nguyên vị trí cũng dựng lại đúng hai phần. Kiểm thử mô phỏng xác nhận thay đổi Sketch dùng chung chỉ dựng lại hai chi tiết sử dụng nó, vòng lắp ráp và thiếu chi tiết chuẩn không ảnh hưởng khối độc lập.
- `cargo test --offline --features native-step --bin ai-hub api::cad:: -- --test-threads=1` đạt 33, bỏ qua đo hiệu năng STEP và xếp cửa sổ thật. `cad_session_api` dùng phiên thử để mở lại bản nháp, kiểm tra không thể áp dụng khi còn lỗi, hoàn tác và làm lại riêng trên bản nháp, sau khi áp dụng bản sửa có thể hoàn tác về bản hoàn chỉnh trước đó.
- Với `MSCAD_LOCAL=1` và `MUTIS_CAD_TEST_URL=http://127.0.0.1:7878`, Node chạy tuần tự 8 bộ thử CAD, lắp ráp, Sketch, liên kết MSCAD, mở lại và soạn tin nhắn, đạt 69/69. `reply-preview.test.cjs` kiểm tra mở lại bản nháp không phát lại lệnh AI. Mô phỏng ProjectPane xác nhận 3/5 khối cùng hai dòng lỗi và chờ, chặn lưu .mscad và xuất STEP cho tới khi áp dụng đủ 5/5. TypeScript đạt, ESLint 0 lỗi và 16 cảnh báo.
- Kiểm tra dựa trên mẫu thử, API và mô phỏng thành phần. Chưa quan sát trực tiếp giao diện desktop, chưa dùng AI thật hoặc phiên hộp nuôi cua gốc. Phạm vi là lỗi dựng từng chi tiết sau khi đọc được cấu trúc tài liệu. Việc giới hạn AI chỉ sửa đúng ID thuộc giai đoạn 5.

### 5. Cho AI sửa đúng phạm vi

- Thay yêu cầu viết lại toàn bộ chương trình bằng sửa theo ID. Gửi lỗi có cấu trúc, hình học cần thiết và tham chiếu liên quan. Kiểm tra bản sửa thuộc đúng phiên và phiên bản bản vẽ. Từ chối thay đổi ngoài phạm vi trước khi áp dụng.
- Đồng bộ bộ đếm giữa `ai-cad-pane.tsx`, `cad-program.ts`, `ai-cad.ts` và dữ liệu phiên. Dừng sớm nếu cùng chi tiết, bước, mã lỗi và vị trí lặp lại mà sai số hoặc số lỗi không giảm. Khi không đo được tiến triển, dừng khi lỗi tương tự lặp lại. Tách lượt xem ảnh khỏi lượt sửa.
- Thử thành công ngay, sửa thành công ở lượt 3, lỗi lặp ở lượt 2, lỗi khác nhau đến hết hạn mức, hủy giữa lượt, chuyển bản vẽ và mở lại. Xác nhận không có lượt sửa thứ 4, không ghi đè chỉnh sửa mới và không gửi lại khi mất kết nối.

Kết quả ngày 29/12/2026

- Máy chủ ghi nhận lượt theo mã yêu cầu gốc trước khi gửi AI và kiểm tra phiên bản bản vẽ. Mỗi phản hồi có mã riêng. Chỉ nhận thay đổi tại bước lỗi và Sketch riêng đủ điều kiện. Giữ nguyên mục tiêu kích thước. Nếu không xác định được bước, dừng để người dùng kiểm tra. Khi dựng thành công sau sửa, dừng ngay. Luồng xem ảnh riêng chỉ chạy khi lần dựng đầu thành công.
- `test-cad-program.mjs` kiểm tra thành công ngay hoặc ở lượt 3, lỗi lặp ở lượt 2, lỗi khác nhau liên tiếp, số lỗi hoặc sai số giảm, từ chối đổi ID, bước, tham số ràng buộc và Sketch dùng chung. Khi bộ dựng không trả sai số, so sánh số lỗi tại cùng vị trí.
- `reply-preview.test.cjs` chạy hàm xử lý của bảng AI CAD với phản hồi AI và API mô phỏng. Đã thử hủy lúc chờ, chuyển tab rồi quay lại, thay đổi phiên bản, xung đột lượt, sai mã phản hồi, mất kết nối và mở lại. `cargo test --offline --features native-step --bin ai-hub api::cad:: -- --test-threads=1` kiểm tra backend mới. Bộ thử web chạy với OCCT tại 127.0.0.1:7878. Chưa gọi AI thật hoặc phát lại phiên hộp nuôi cua gốc.

### 6. Tái hiện được lỗi theo phiên

- Lưu theo mã bản vẽ, phiên, phiên bản và lượt thử trong phạm vi lưu trữ CAD. Ghi lệnh tối thiểu đủ tái hiện, Sketch liên quan, phiên bản bộ dựng, dung sai, mã lỗi, thay đổi và kết quả. Giới hạn dung lượng và thời gian lưu. Không lưu khóa truy cập, toàn bộ chat hoặc ảnh không cần thiết.
- Phát lại trong môi trường thử độc lập, không gọi AI thật. So sánh mã lỗi, bước, chi tiết, số khối và kích thước trước và sau sửa. Kiểm tra xóa bản vẽ, phiên khác và tình huống gặp lỗi khi ghi nhật ký.
- Dùng hai mẫu hồi quy mô phỏng hộp nuôi cua gồm liên kết mặt không hợp lệ và viền sau lỗi ở bước đùn đầu tiên. Chưa có lệnh gốc của phiên để kết luận nguyên nhân. Nếu lấy được dữ liệu gốc, thêm ca phát lại riêng và ghi rõ kết quả. Không dùng kết quả mô phỏng để xác nhận đã sửa phiên thật.

### Cách phát lại giai đoạn 6

- Khi AI CAD gặp lỗi dựng chi tiết hoặc tự sửa Sketch, phiên ghi chuỗi dựng gần nhất vào `cad-sessions/<chat hoặc local>/<mã bản vẽ>.trace.json` trong thư mục dữ liệu MutiS. Lượt 0 là lần dựng đầu, tiếp theo là tối đa 3 lượt dựng lại. Mỗi tệp tối đa 8 MiB. Tệp hết hạn sau 7 ngày tính từ lần ghi cuối, được dọn khi truy cập và khi mở phiên CAD (quét toàn kho tối đa mỗi giờ một lần).
- Tệp có mã phiên, bản vẽ, phiên bản tài liệu, mã yêu cầu, phiên bản ứng dụng và OCCT, dung sai, lệnh đã tính giá trị, Sketch được tham chiếu, thay đổi theo ID, lỗi và kết quả đo. Tên, nhãn và màu được thay bằng giá trị cố định. Không lưu tin nhắn, ảnh, khóa truy cập hoặc nội dung biểu thức. Tệp vẫn chứa hình học thiết kế nên cần bảo vệ như bản vẽ.
- Từ thư mục dự án, chạy `node web/scripts/replay-cad.mjs "<đường dẫn tệp .trace.json>"` với OCCT Native cục bộ. Mặc định dùng `http://127.0.0.1:7878`. Có thể đổi cổng qua `MUTIS_CAD_TEST_URL`. Công cụ chỉ gọi API dựng khối, không gọi AI hay lưu vào phiên. Mỗi lượt dùng bộ nhớ đệm trống. Lệnh trả mã lỗi nếu khác kết quả đã lưu.
- Chạy bộ thử với `MUTIS_CAD_TEST_URL=http://127.0.0.1:7878` và `MSCAD_LOCAL=1`. Dùng `cargo test --offline --features native-step --bin ai-hub api::cad:: -- --test-threads=1` cùng `node --test --test-concurrency=1 web/scripts/test-cad-trace.mjs web/scripts/test-cad-program.mjs web/scripts/test-ai-cad.mjs web/scripts/test-mscad.mjs web/scripts/test-sketch.mjs web/scripts/test-assembly.mjs web/scripts/test-mscad-links.mjs web/scripts/reply-preview.test.cjs web/scripts/composer-draft.test.cjs`.

### Kết quả ngày 29/12/2026

- Backend có OCCT Native đạt 33 bài, 2 bài bị bỏ qua (đo hiệu năng STEP trên đĩa và sắp xếp cửa sổ Windows). `cad_session_api` kiểm tra tệp theo phiên, thứ tự lượt, phiên bản cũ, từ chối tên riêng, dọn tệp hết hạn, lỗi ghi và xóa nhật ký ở hai chat mà vẫn giữ bản vẽ khác. Tiến trình Node đọc tệp thật do Rust ghi, tái hiện `INVALID_SUPPORT` ở bước 2 và dựng lại một khối 20 × 10 × 5 mm sau sửa.
- Bộ Node phía trên chạy kèm `web/scripts/test-geometry-cache.mjs`, đạt 76/76. `node web/scripts/test-cad-tools.cjs --edges` đạt. TypeScript đạt, ESLint 0 lỗi và 16 cảnh báo. `reply-preview.test.cjs` kiểm tra 4 lượt ghi, gồm lượt đầu và ba lượt sửa, cùng tình huống API ghi lỗi nhưng bản vẽ vẫn lưu được.
- Hai mẫu khay giả lập đều từ 1 khối 400 × 315 × 5 mm thành 2 khối có kích thước bao 400 × 315 × 25 mm. Đã kiểm tra ID, bước, mã lỗi, sai khác khi sửa dữ liệu kiểm thử, giải mã gói hình học và các hình chiếu. Lỗi liên kết mặt phát sinh thật ở bước 2. Phản hồi `EXTRUDE_FAILED` ở bước 1 được mô phỏng phía web, còn `primitive_reports_native_diagnostics` kiểm tra riêng nhánh đùn lỗi của C++. Ca khe hở 0,000001 mm dùng gợi ý sửa mô phỏng và dựng kết quả với OCCT.
- Chưa có lệnh gốc để xác nhận nguyên nhân ở phiên hộp nuôi cua thật. Không gọi AI thật, không chạy kiểm thử giao diện desktop và chưa triển khai bản mới. Các bài thử chỉ dùng dữ liệu QA.

## Phục hồi CUT_NO_EFFECT

| Mục | Tên | Điều kiện đạt | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| C1 | Phục hồi BE | Kiểm tra hướng, khoảng cách, độ sâu và thể tích. Giữ lỗi kèm dữ liệu Sketch khi không an toàn. | done | Rust/OCCT native-step đạt 69 bài, bỏ qua 6. reversed_through_cuts_are_atomic kiểm tra cắt liên tiếp, khe hở 1 mm, ràng buộc và cắt nông. Xem target/cut-verify.log. |
| C2 | Phát lại | Kiểm thử OCCT và đối chiếu hai chi tiết máy chiếu với dữ liệu gốc | done | projector_recovery_build đạt riêng. MSCAD từ 49/51 lên 51/51 STEP. Đảo hướng cắt núm 18 mm và hai bước chân U 86 mm. Đã kiểm tra manifest và 51 STEP trong target/projector/p2/mscad/replay/Projector-Recovered.mscad. |

## Thứ tự tích hợp

Thực hiện từ 1 đến 6. Dùng mã lỗi của giai đoạn 1 xuyên suốt các bước sau. Giai đoạn 3 chỉ bật cho loại sửa đã qua kiểm thử. Giai đoạn 4 phải bảo toàn bản vẽ trước khi bật vòng sửa nhiều lượt ở giai đoạn 5. Khi nghiệm thu cuối, ghi riêng kết quả kiểm thử backend có OCCT Native, giao diện và phát lại phiên.
