# MSCAD dùng ảnh gốc làm nguồn chính

| Đợt | Giai đoạn | Điều kiện hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1A | Truyền ảnh gốc | Đối chiếu 5 ảnh, thứ tự, chất lượng, lượt sửa và dữ liệu gửi nhà cung cấp, tách ảnh kết xuất | partial | Rust chọn ảnh từ các lượt của tab hiện hành sau xác minh quyền. Máy chủ giả lập nhận nguyên byte 5 PNG theo thứ tự khi sửa, lượt duyệt nhận thêm ảnh kết xuất cuối và lịch sử chỉ lưu tệp mới. Chưa xác nhận 5 ảnh máy ảnh ban đầu và phiên AI thật.  Máy chủ giả lập nhận ảnh qua cả OpenAI-compatible và Codex CLI. Quyền đọc thư mục 5 ảnh ban đầu bị từ chối. |
| 1B | SpaceSift tùy chọn | AI ưu tiên ảnh gốc, phân biệt suy đoán và quan sát, vẫn nhận ảnh khi phân tích lỗi hoặc tắt | partial | Backend xử lý chế độ, gợi ý và giới hạn thời gian. Tắt, lỗi khởi động và chạy SpaceSift thật đều chuyển đủ 5 tệp. Kiểm thử riêng khi quá hạn đạt. Chưa xác nhận cách mô hình thật diễn giải gợi ý.  Gói nội bộ cài thử nhận được 5 tệp và phân tích ảnh thứ năm. Cả hai adapter tiếp tục gửi ảnh khi thiếu SpaceSift. |
| 2C | Phân tích vật thể | Xác định bộ phận, liên kết, vùng chưa rõ và trình tự dựng | partial | Backend kiểm tra construction khi có. Đã sửa lỗi EPERM khi tự tìm Codex trên Windows x64 bằng cách ưu tiên tệp chạy đi kèm npm. Codex CLI và OpenAI-compatible qua máy chủ giả lập đạt cả khi có và thiếu mô hình SpaceSift. Với TMP và TEMP trỏ tới target, 5 ảnh xem trước khớp từng byte, lượt duyệt 6 tệp. Chưa kiểm chứng phân tích của AI thật với 5 ảnh gốc. |
| 2D | Dựng hình | Thân liền khối, chi tiết dùng chung mốc và tham số | done | 30/12/2026, tray_rebuilds_with_aligned_hole_and_insert đổi X/Y/B/H/T, xác nhận lỗ và trụ cùng tâm (120,210) trong lệnh đã biên dịch. Open CASCADE dựng riêng thân kèm gân và lỗ, STEP có 1 MANIFOLD_SOLID_BREP, kích thước 320 × 400 × 170 mm, thể tích 2 632 966,938 mm³ khớp công thức trong 0,1 mm³. Mẫu kiểm thử, chưa đối chiếu hộp trong ảnh. target/stage2-verified.log đạt 26/26 với cargo test --offline --features native-step --bin ai-hub -- api::cad::session spacesift features::providers::cli::discovery --include-ignored --test-threads=1 --nocapture. |
| 3E | Kiểm tra hình học | Phát hiện hở, rời, giao khối, sai tâm và sai kích thước | done | Đạt trên mẫu lắp ráp OCCT trong target/stage3.log. overlap_gap_and_drain_axis kiểm tra tiếp xúc, khe 0,1 mm, giao thể tích và lệch trụ 1 mm. separate_inside_and_outside_and_unique_mount và dimensions kiểm tra chi tiết rời và kích thước. Ngưỡng tiếp xúc 0,05 mm. Suy tâm trụ thoát chỉ cho trụ đứng nhận diện theo tên, không có mount, một lỗ tròn xuyên gần tâm trên mặt XY của thân chính chưa biến đổi. Chưa kiểm tra độ kín nước hay mọi khe trên cùng một chi tiết. |
| 3F | Phản hồi hình ảnh | AI nhận ảnh kết xuất nhiều góc cùng ảnh gốc | partial | Rust hướng dẫn so sánh bốn góc, phân biệt ảnh cuối với 5 ảnh tham chiếu. spacesift_upload_to_provider_preserves_originals kiểm tra đủ 6 tệp đúng thứ tự qua API giả lập. Dùng 5 ảnh xem trước và tệp giả lập ảnh kết xuất. Chưa kiểm chứng WebGL đến AI thật với 5 ảnh gốc. |
| 3G | Tự sửa | Kiểm tra tối đa 3 vòng và giữ bản tốt nhất | partial | cad_session_api giới hạn 3 lượt, giữ bản cũ khi sai số tăng và cho CUT_NO_EFFECT thử thêm một phương án khi khoảng cách không đổi. Đã tái hiện và sửa bản sao 6acdca57 (target/box-verified.log). Nếu ngang điểm hình học thì giữ bản hợp lệ mới nhất. Chưa xác minh AI tự chọn đúng cách sửa từ ảnh thật. |
| 4H | Đối chứng | So sánh 4 cấu hình trên 5 ảnh, STEP chỉ dùng để chấm | partial | Đã chạy A–D trên 5 ảnh xem trước với lệnh định sẵn, SpaceSift và OCCT thật. C chặn trụ rời, D xác minh lệnh sửa. [Số đo](../target/test-reports/mscad-4h/bef9bb56-fbda-4bc9-acc3-0d4385040f43/report.json). Còn thiếu 5 ảnh máy ảnh, lượt AI thật, token và STEP chuẩn cùng phạm vi để tính độ giống, sai số và đánh giá chi tiết thiếu. |
| 5A | Đọc hình học cơ khí | AI phân biệt nghiêng, côn, bậc, vát và phối cảnh trên ảnh thật | partial | Máy chủ giả lập nhận hướng dẫn construction.views khi dựng từ 5 ảnh xem trước, tách lượt duyệt. Chưa có mô hình thị giác thật được cấu hình cho bài thử. |
| 5B | Đường bao từng góc | Ghi nguồn ảnh, vùng khuất và đối chiếu các góc trên bộ ảnh thật | partial | Ảnh cạnh có thước cho thấy cạnh đầu chéo so với gân, chưa suy ra góc chính xác. Đã thử hai góc mô phỏng, góc đầu bị khuất. Truy cập bộ 5 ảnh phiên trước bị từ chối. Backend ghi số ảnh gốc theo chat và mã lượt, bỏ lượt duyệt. Máy chủ giả lập nhận đủ 5 ảnh thử. API từ chối 0, 1, 3 mục khi cần 2 và nhận đủ 2. Chưa xác minh nội dung từng góc trên 5 ảnh thật. |
| 5C | Ràng buộc hình học | Kiểm tra đặc điểm quan sát với biên dạng dùng để dựng, thử cả cạnh nghiêng và đứng | partial | photo_outline_checks_resolved_body_profile chặn cạnh đứng khai báo nghiêng ở góc thứ hai. OCCT tạo một khối STEP mỗi mẫu, thể tích nghiêng 10.800 và đứng 12.000 mm³. Chưa kiểm cung và đường bao cuối của hộp thật. Chặn thiếu construction.views khi dựng mới có số ảnh lưu từ backend. cad_session_api thất bại trước sửa, đạt sau sửa. Rust 23 đạt, 2 bỏ qua. Web 42 đạt, 3 bỏ qua. TypeScript đạt. Nhật ký target/mscad-5-before.log, target/mscad-5-guard.log và target/mscad-5-guard-web.log. Kiểm thử photo_program_names_preserve_geometry_and_field_errors tái hiện Unsupported field name ở program, đạt sau sửa. Chấp nhận nhãn văn bản, báo đường dẫn trường lạ. Chưa chạy lại JSON gốc của phiên Opus. Nhật ký target/mscad-name-before.log và target/mscad-name.log. Bổ sung 5C — báo tọa độ và nguyên nhân, dò ứng viên, sửa đúng tham chiếu hoặc biên dạng qua AI, dùng chung tối đa 3 lượt rồi kiểm lại. Đã thử sai chỉ số, cạnh đứng, sửa đầu mút nối, từ chối đổi hướng khai báo, sửa ngoài phạm vi và lượt 4. Rust 26 đạt, 2 bỏ qua. Web 56 đạt, 3 bỏ qua. TypeScript đạt. Nhật ký target/outline-repair-before.log, target/outline-repair.log, target/outline-web.log. Chưa chạy lại lệnh Opus gốc với AI thật. Đã tái hiện Expected profile feature với common tại nét YZ [360,17]–[390,62]. Dùng chung quy tắc 7 thao tác với kernel, chỉ tự đối chiếu khi có đúng một thao tác dùng cùng bản phác. OCCT dựng mẫu một khối 50.625 mm³. Rust 25 đạt, 2 bỏ qua. Web 56 đạt, 3 bỏ qua. Nhật ký target/outline-profile-before.log, target/outline-profile.log, target/outline-profile-web.log. |
| 5D | Đối chiếu ảnh | Phát hiện sai lệch đường bao giữa hình chiếu và ảnh gốc | partial | AI chọn 3–16 mốc trên một ảnh gốc. Rust chiếu lưới OCCT một chi tiết lên XY/XZ/YZ, đo một biên theo từng lát. Kiểm thử YZ với mốc giả lập và máy chủ giả lập nhận 5 ảnh, loại ảnh duyệt khỏi số ảnh gốc. Chưa xác minh mốc AI trên ảnh thật. |
| 5E | Tự sửa | Dựng lại vùng sai và xác nhận sai lệch giảm | partial | So cùng mốc trước và sau sửa. Yêu cầu giảm trung bình ≥ 0,5 điểm % và từng mốc không xấu thêm quá 1 điểm %. Mẫu OCCT từ 10% xuống dưới 0,1%, chặn sửa ngược và sửa không tiến bộ. Mục detail không đo đường bao. Chưa kiểm vòng tự sửa bằng AI thật. Rust 23 đạt, 2 bỏ qua. Web 42 đạt, 3 bỏ qua. target/mscad-5de.log và target/mscad-5de-web.log. |
| 5F | Nghiệm thu | So sánh trước và sau trên ảnh hộp, kiểm đầu nghiêng, chân, cung đáy, khe U, gân, cửa và xuất STEP | todo | — |
| 6A | Căn mặt ghép | Backend tìm mặt ghép và tính góc, dịch chuyển cho cửa nghiêng | partial | OCCT lấy mặt phẳng, Rust tính góc quanh X và độ dịch theo mốc cha. Mẫu OUTSIDE_ASSEMBLY và INVALID_ATTACHMENT căn đúng −1,146°. Chỉ tự căn khi góc lệch ≤5°, khe hở ≤ min(5 mm, 5% chiều cao), nghiệm duy nhất. Chưa chạy bản nháp Opus thật. |
| 6B | Kiểm tra lắp ráp | Xác minh tiếp xúc, khe hở và va chạm trước khi tự sửa hoặc gọi AI | partial | Kiểm lại cụm bằng OCCT trước khi trả liên kết. Mẫu có vật cản, khóa, khoảng cách chỉ định và cửa quá xa không tự căn. Không tăng dung sai 0,05 mm. Chưa nghiệm thu khe hở bản lề thật. Rust 22 đạt, web 56 đạt 3 bỏ qua, TypeScript đạt. target/door-before.log, target/door.log, target/door-web.log, target/door-ts.log. |
| 6C | Thiết kế phần tiếp nhận | AI khai báo từng quan hệ và vị trí lỗ, khe hoặc mặt đỡ trước khi dựng cụm | partial | Skill CAD và construction.fits. tray_rebuilds_with_aligned_hole_and_insert chặn thiếu quan hệ và sai bước khoét, giữ liên kết khi đổi tham số. Chưa bắt buộc với lệnh thiếu construction, contact chỉ xác định thân, chưa chọn mặt cụ thể. |
| 6D | Ràng buộc lắp ghép | Kiểm tra lỗ, khe, đồng tâm, kích thước, chiều sâu, khe hở và khả năng lắp, phân biệt tiếp xúc và chuyển động | partial | receiving_fits_use_actual_gap_and_bore đạt với chốt trụ Z, khe và cửa chữ nhật XY. OCCT đo khoảng cách và mặt trụ, phần chữ nhật dùng biên dạng và hộp bao. Chưa kiểm chứng mặt nghiêng, nhiều nét, hành trình cửa hay bản lề thật. Rust api::cad:: native-step đạt 52, bỏ qua 5. Web đạt 49, bỏ qua 3. TypeScript --incremental false đạt. |

### 3G — Điều tra bản nháp 6acdca57

Tái hiện trên bản nháp thật, giữ nguyên phiên người dùng. Bước 14 có vùng cắt thứ 11 cách vật liệu 0,156683 mm. Hai lỗ phía sau nằm trong lòng đã khoét. Kernel nay báo nét, biên và khoảng cách. Backend chuyển thêm vị trí và giao khối của các chi tiết khác khi thử sửa, áp dụng xyz/yaw cho chi tiết dựng từ sketch và phân biệt lưới thoát đáy có lỗ riêng với nắp ống.

Bản sao thử nghiệm đổi tâm hai lỗ Y=392 thành 396,5 mm, đặt ngàm tại X=293 thay vì 300 và hạ hai chốt 0,2 mm để tì vào thành lỗ. Các số này là lựa chọn sửa theo hình học, chưa đo trên vật thật. Cùng hai tâm thoát (160,342) và (282,264) mm như bản gốc. Dựng 7/7, không có lỗi lắp ráp tĩnh. Chưa thử chuyển động cửa, độ kín hoặc dung sai chế tạo. 21 kiểm thử Rust đạt, 41 Node đạt và 3 bỏ qua, TypeScript đạt. Tệp target/box-repaired.mscad dùng tọa độ đặt chi tiết, target/box-compatible.mscad chuyển tọa độ vào mặt phẳng sketch.

### 4H — Thử luồng ngày 30/12/2026

Cargo 1.94.1 chạy `mscad_4h` đạt 1/1 trong 38,29 giây, xem `target/stage4.log`. Đây là phép thử cơ chế với một khay và một trụ, không dùng để kết luận cấu hình nào dựng hộp thật chính xác hơn. Cùng 5 PNG đã tách nền theo thứ tự, kiểm tra SHA-256 và từng byte. Cả bốn nhánh đều nhận cùng lệnh ban đầu. Chỉ D nhận lệnh sửa định sẵn.

| Nhánh | Đầu vào và xử lý | Thời gian ghi nhận | Kết quả |
|---|---|---:|---|
| A | Chỉ ảnh | 1,024 s | Giữ mẫu, hậu kiểm thấy trụ rời |
| B | Ảnh và SpaceSift | 11,819 s | Giữ mẫu, hậu kiểm thấy trụ rời |
| C | B và kiểm tra hình học | 10,198 s | Chặn mẫu có DETACHED_PART |
| D | C và tối đa 3 lượt duyệt | 9,609 + 1,129 + 0,630 s | Lượt sửa hạ chân trụ từ Z=12 về Z=6 mm, mặt trên đáy ở Z=6. Lượt kế tiếp dừng. |

Thời gian từng lượt gồm chuẩn bị và dựng nếu có, không gồm tải ảnh lên, hậu kiểm A/B hay suy luận AI. Mỗi nhánh chỉ chạy một lần. Không có số token. Hai lượt duyệt D dùng 5 ảnh tham chiếu và 1 ảnh bốn góc từ lưới OCCT. Góc thấp có thể che chân trụ, phép kiểm tra tiếp xúc cung cấp bằng chứng riêng.

Chạy từ gốc kho sau khi cấu hình MSCAD_QA_SPACESIFT và SPACESIFT_PYTHON như đợt 1. Đặt MSCAD_QA_IMAGES tới thư mục chứa preview-1.png đến preview-5.png cho bài thử. Với dữ liệu thật, đặt MSCAD_4H_ORIGINALS thành 5 đường dẫn JPEG/PNG theo thứ tự, phân cách bằng dấu chấm phẩy trên Windows. Đặt MSCAD_4H_MODEL thành tên mô hình thị giác trên API tương thích OpenAI tại 127.0.0.1:1234. Khi thiếu tên mô hình bài thử dùng lệnh định sẵn. Kết quả cục bộ trong target bao gồm bản sao ảnh, không chia sẻ cả thư mục.

```powershell
cargo test --offline --features native-step --bin ai-hub mscad_4h -- --ignored --nocapture
node web/scripts/score-mscad-4h.mjs --self-test
```

Sau khi hoàn thành A–D với ảnh gốc và mô hình thật, chỉ chạy `node web/scripts/score-mscad-4h.mjs <thư-mục-lượt-chạy> <STEP-chuẩn>` khi cùng trục, tư thế cửa và phạm vi chi tiết. Bộ chấm riêng đo sai số kích thước bao XYZ và IoU hình chiếu XY/XZ/YZ sau khi căn tâm, giữ tỷ lệ mm. Nếu STEP chỉ gồm thân và cửa, cần tách đúng các chi tiết đó trước khi chấm. Chưa tự chấm các chi tiết khuất. Node 24.15.0 đã kiểm tra lưới trùng, lưới kéo giãn và STEP khối bo góc. Bộ chấm từ chối kết quả định sẵn hoặc ảnh xem trước trước khi mở STEP.

## Nghiệm thu đợt 1 trên máy cục bộ

[Kiểm thử tích hợp](../src/api/chat/handler/spacesift/tests/originals.rs) gọi trực tiếp handler tải tệp và chat, rồi đối chiếu yêu cầu HTTP đến máy chủ OpenAI tương thích giả lập trên 127.0.0.1. Không gọi dịch vụ AI bên ngoài. Bộ mẫu gồm preview-1.png đến preview-5.png đã tách nền, không thay cho nghiệm thu ảnh chụp ban đầu.

| Trường hợp | Đầu ra xác nhận |
|---|---|
| Tắt SpaceSift hoặc tiến trình không khởi động | HTTP 200 từ handler chat, nhận probe-ok, 5 tệp khớp từng byte ở mỗi lượt |
| Chạy SpaceSift thật | HTTP 200, gợi ý 2D và 5 tệp khớp từng byte |
| Duyệt mô hình | HTTP 200, 5 ảnh và 1 tệp mô phỏng kết xuất cuối, lịch sử lượt này chỉ có 1 tệp |
| Hết thời gian | Kiểm thử hàm chờ với hai tác vụ không trả lời, chuyển sang dùng ảnh trực tiếp |
| Lỗi quyền và giới hạn | Từ chối ảnh khác chat, không hạ cấp yêu cầu CAD bị từ chối ảnh thành văn bản |

Bản release SpaceSift cũ từ chối ảnh thứ năm. Đã biên dịch lại bằng `cargo build --offline --release --manifest-path C:/GitHub/SpaceSift/Cargo.toml`. Cần dùng đúng tệp mới khi đóng gói. Tiến trình con trong sandbox không đọc được tệp tạm. Lượt tích hợp cuối chạy ngoài sandbox.

- Cargo 1.94.1 đạt 14/14 trong phạm vi đợt 1, gồm [CLI và API](../src/api/chat/handler/spacesift/tests/local.rs) với phản hồi AI giả lập và [cài đặt nội bộ](../src/api/extensions/tests.rs) với 5 JPEG mẫu. CLI dùng một ảnh thử. Bài kiểm tra từng byte của 5 PNG dùng API tương thích OpenAI. Không kết luận về chất lượng nhận diện của AI thật.
- Gói nội bộ 0.2.0 cũ chưa chứa bản hỗ trợ 5 ảnh. Đã cập nhật mã băm trong scripts/spacesift.json và so sánh toàn bộ thông tin gói để phát hiện bản mới cùng số phiên bản. SHA-256 gói ZIP thử nghiệm là `e849ed5832cae6c3eb05ca044898288d2b06d4745746e9d40c50644ffbcbc5bd`. Chưa thay đổi bản cài của người dùng.

```powershell
$env:MSCAD_QA_IMAGES=(Resolve-Path target/test-reports/spacesift/bc-relations).Path
$env:MSCAD_QA_SPACESIFT='C:\GitHub\SpaceSift'
$env:SPACESIFT_PYTHON=(Get-Command python.exe).Source
$env:SPACESIFT_HOME=$env:MSCAD_QA_SPACESIFT
$env:AI_HUB_CONFIG_PATH=Join-Path (Get-Location) ("target\spacesift-"+[guid]::NewGuid()+"\config.json")
python scripts/package-spacesift.py
cargo test --offline --bin ai-hub -- spacesift cad_images a_model_without_vision --include-ignored --test-threads=1 --nocapture
```

- Node 24.15.0 đạt 48, bỏ qua 3 bằng `node --test web/scripts/test-ai-cad.mjs web/scripts/test-spacesift-chair.mjs web/scripts/test-spacesift-mode.mjs web/scripts/composer-draft.test.cjs web/scripts/reply-preview.test.cjs`.
- `npm.cmd --prefix web run typecheck -- --incremental false` đạt.
