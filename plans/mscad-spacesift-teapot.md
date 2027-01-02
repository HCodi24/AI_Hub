# MSCAD và SpaceSift — dựng hình từ nhiều góc

Mốc ban đầu trong `target/test-reports/cad-3way/` — `result-mscad-spacesift.json` có 4 chi tiết. `out/mscad-spacesift.score.txt` ghi 2 khối, IoU 0,024. Thân và nắp đều dùng Revolve. Chưa rõ nguyên nhân. Giữ riêng kết quả cũ. Chỉ dùng STEP chuẩn khi chấm điểm, không đưa vào lượt dựng từ ảnh.

| Đợt | Công việc | Tiêu chí hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Tái hiện và khoanh vùng | Chạy lại tài liệu cũ, ghi lỗi đầu tiên của thân và nắp riêng, tách phép xoay khỏi bước cắt. Truy vết 4 ảnh, dữ liệu SpaceSift tới AI và lượt sửa. Nếu thiếu log, chạy lại có ghi log và phân biệt với lần gốc. | done | Nhật ký gốc và thử nghiệm đối chứng bên dưới. |
| 2 | Sửa nguyên nhân đã xác định | Sửa đúng tầng phát sinh lỗi. Kiểm thử biên dạng, cung và trục xoay. Dựng được thân Ø140 mm và nắp thành hai khối hợp lệ. Biên dạng sai phải báo rõ vị trí. | done | 2A–2D đạt. OCCT xác nhận 4 khối riêng, thân Ø140 mm. Khe hở thử nghiệm báo đúng nét 5. |
| 2A | Hình học nền tảng | BE tính cuối cung, nối sai số nhỏ, kiểm tra biên và trục Revolve. Dữ liệu gốc dựng 4/4, thân Ø140 mm. Kiểm thử trường hợp sai. | done | OCCT dựng 4/4 khối có thể tích dương, thân rộng 140,0000002 mm theo Y. 77 bài API CAD, 1 bài replay ấm và 2 bài kernel đạt. Còn 7 bài bỏ qua. |
| 2B | Sketch liên tục ở BE | AI chỉ khai báo điểm đầu một lần, nối đoạn thẳng, dựng cung qua ba điểm và đóng biên. Kiểm tra khối OCCT, lỗi hình học và tương thích Sketch cũ. | done | Rust session/compiler/compact/path.rs và tests/continuous.rs. OCCT đo 15 × 10 × 5 mm, 696,349541 mm³. API CAD đạt 80, lỗi 0, bỏ qua 8. Replay ấm chạy riêng đạt 4/4, Ø140 mm. TypeScript đạt. |
| 2C | Bézier và hướng dẫn AI | BE nhận Bézier bậc ba nối tiếp trong Sketch. Hướng dẫn AI chọn phương pháp dựng. Kiểm tra biên dạng cong qua OCCT, dữ liệu sai và tương thích 2B. | done | native_bezier kiểm tra Extrude và Revolve qua OCCT. API CAD đạt 81, replay ấm đạt riêng. Web lưu và đọc lại đúng điểm điều khiển. TypeScript đạt. |
| 2D | Kiểm soát chất lượng MSCAD | BE kiểm tra tính hợp lệ, số khối và kích thước, cung cấp chẩn đoán cho AI. Hồi quy 2A–2C và ấm 4/4, thân Ø140 mm. | done | quality_detects_split_and_size_mismatch, primitive_reports_native_diagnostics và replay_revolve_teapot đạt. Hồi quy 2A–2C đạt. |
| 3 | Kiểm tra và tự sửa từng phần | Xác minh thân trước phụ kiện. Thử lỗi có chủ đích, giữ nguyên phần đúng, phục hồi đủ 4 khối hoặc báo rõ phần còn thiếu khi hết lượt. Chỉ thử Loft nếu giữ được kích thước và hình dạng yêu cầu. | done | OCCT và phản hồi AI mô phỏng đạt 2→3→4. Khi thân trả null, nắp vẫn sửa được, còn đúng thân lỗi. Replay ấm gốc đạt 4/4, thân Ø140 mm. |
| 4 | Đối chiếu 4 góc và sửa sai lệch | Kết xuất cùng góc nhìn, so đường bao từng ảnh, đánh dấu phần thiếu và chạy lại vòng sửa. Ghi điểm trước và sau, giữ kết quả tốt hơn mà vẫn đúng kích thước. | done | teapot_four_views đạt 80,46% → 88,61% IoU trung bình, loại bản thiếu quai khi đảo chiều. Thân Ø140 mm. Vòng sửa dùng phản hồi AI mô phỏng. |
| 5 | Kiểm thử hồi quy | Dựng mới từ ảnh với SpaceSift bật và tắt, cùng mô hình AI, đề bài và giới hạn lượt sửa. Bản tích hợp phải có đủ 4 khối hợp lệ, thân Ø140 mm, lưu và mở lại được. Báo cáo IoU, sai lệch từng góc và kiểm tra bình hoa, chai, ly không suy giảm so với mốc trước sửa. | partial | Hai cặp AI thật. Phát lại sau sửa BE đạt 4/4, Ø140, lưu và mở lại được. Thiếu mốc trước sửa của ba mẫu khác, chưa xác nhận dữ liệu SpaceSift đến AI và lượt tự lưu trực tiếp trên BE mới. |

## Các đợt bổ sung để hoàn tất đợt 5

Xử lý tại BE theo thứ tự 5A → 5B → 5C → 5D. Trước khi sửa, lưu lệnh lỗi gốc và đo mốc bình hoa, chai, ly trên cùng phiên bản. Ghi rõ phiên bản và dữ liệu đầu vào. Nếu thiếu mốc lịch sử, ghi riêng mốc mới.

| Đợt | Công việc | Tiêu chí hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 5A | Chuẩn hóa lệnh AI | Phát lại Bézier có điểm cuối lặp, thiếu to và trường hợp mơ hồ. Chỉ phục hồi khi xác định duy nhất điểm cuối. Kiểm tra integral, uncertain, sequence và báo đúng đường dẫn từng trường thiếu hoặc sai kiểu. Giữ nguyên lệnh hợp lệ và dữ liệu gốc. | done | packed_bezier_endpoint, repeated_bezier_endpoint, construction_list_paths và replay_stage5a_commands đạt. Hai lệnh gốc biên dịch thành 4 và 2 chi tiết. Xem nhật ký 5A bên dưới. |
| 5B | Kiểm tra hình học và lắp ghép | Trong cùng lượt, báo mọi lỗi kiểm tra được kèm chi tiết, nét hoặc bước và số đo. Phát hiện quai, vòi chồng thân và nắp không che kín miệng. Phân biệt gắn liền với tháo rời theo ý đồ thiết kế. Không tự gộp khi chưa rõ. Kiểm tra cả mẫu lắp đúng. | done | OCCT và đối chứng ở mục 5B. Cargo 1.94.1, cargo test --locked --features native-step --bin ai-hub api::cad:: -- --test-threads=1 đạt 89, lỗi 0, bỏ qua 12 (target/test-reports/5b-all.log). Bài phát lại đã chạy riêng và đạt. |
| 5C | Gọi AI sửa khi BE từ chối | Kiểm tra cả lỗi biên dịch trước khi có khối và lỗi sau dựng. Khi cần, gửi lệnh gốc, ảnh và các lỗi cho AI sửa tối đa một lượt. Dựng và kiểm tra lại, bảo toàn phần đúng và kích thước khóa. Không gọi khi đã đạt. Nếu trả null hoặc vẫn lỗi, giữ bản tốt nhất và báo phần còn thiếu. | done | 01/01/2027. BE giới hạn constructionRepair theo trường lỗi. Web dùng chung một lượt trước và sau dựng, duyệt ảnh đợt 4 riêng. reply-preview kiểm tra null, còn lỗi, sai kích thước và giữ nháp. Hai ca AI thật và đối chứng đạt ở 5C.3. |
| 5C.1 | Dựng curvedrod sau Revolve và Cut | Phát lại lệnh gốc, kiểm tra giao và liền khối quai, vòi, đường nước và nắp rời. Báo nguyên nhân nếu không ghép được. | done | 01/01/2027. Lệnh phiên 65473eca-ba86-41d1-8aa5-9ea0f241d178 trong target/test-reports/5c1.json. Trước sửa INVALID_OPERATION bước 3 (5c1-red.log). Sau sửa OCCT dựng thân liền quai và vòi cùng nắp rời, mỗi phần một khối, tổng 226,25 × 140 × 150 mm. Kiểm tra lắp không báo lỗi. Năm đoạn trụ Ø2 mm nối từ lòng ra ngoài vòi đều không gặp vật liệu. Ba bài phát lại 5A–5C.1 đạt (5c1-replay.log). CAD mặc định 90 đạt, 13 bỏ qua, gồm kiểm tra thể tích sau ghép và DISCONNECTED_ROD khi rời (5c1-cad.log). Web 36 đạt, 10 bỏ qua, TypeScript đạt. Bài riêng replay_revolve_teapot thiếu doc trong tệp cũ, lệnh thử bản lan1 bị từ chối. Chưa thử giao diện sau build. |
| 5C.2 | Lỗi JSON khi sửa | Truy nhật ký, phân biệt phản hồi rỗng, ngắt, sai định dạng và lỗi kết nối. Giữ nháp. | done | Phiên 65473eca-ba86-41d1-8aa5-9ea0f241d178 chỉ lưu hai tin gốc. Tái hiện lỗi dòng 1 cột 1 trước khi gọi AI do chữ Original command đứng sau dấu mốc JSON. Web gói originalCommand và chẩn đoán vào một đối tượng cho cả hai nhánh. Rust báo rõ lỗi đầu vào. Kiểm thử repair_prompt_rejects_text_in_project_data_before_provider_call và nhóm skills đạt 9/9 khi đặt TEMP và TMP trong dự án. Web test-ai-cad, test-cad-program, test-cad-exports và reply-preview đạt 83, bỏ qua 13. Bốn ca mô phỏng giữ nguyên nháp, TypeScript đạt. Lệnh thử riêng với tệp ấm gốc bị từ chối trước khi chạy. Nghiệm thu AI thật ở 5C.3. |
| 5C.3 | Nghiệm thu tự phục hồi | Kiểm tra AI thật tối đa một lượt, token, thời gian, giữ phần đúng, xuất STEP và MSCAD khi đạt. | done | 01/01/2027. Hai ca gọi AI một lần mỗi ca, đối chứng không gọi. Giữ thân và tham số. STEP và MSCAD của cả hai bản mở lại đủ hai chi tiết. Xem nhật ký 5C.3. |
| 5C.4 | Đối chiếu tên chi tiết | Khớp construction với parts, chỉ tự sửa tên duy nhất, báo thiếu/thừa/trùng, cho AI sửa tối đa một lượt khi mơ hồ. Kiểm thử robot và ấm. | partial | 01/01/2027. Rust chuẩn hóa hoa thường và khoảng trắng khi duy nhất, báo tên thiếu/thừa/trùng, CONSTRUCTION_NAMES cho một lượt sửa. Robot rút gọn tái hiện lỗi trước sửa và đạt sau sửa, có kiểm tra tên mơ hồ và bản sửa vượt phạm vi. Chưa phát lại lệnh robot gốc hoặc gọi AI thật cho lỗi tên. target/test-reports/5c4-final.log đạt 92 CAD, bỏ qua 14. 5c4-replay.log đạt 11/11 gồm replay_stage5a_commands và replay_stage5b_assembly. Web test-ai-cad.mjs đạt 27, bỏ qua 2. |
| 5D | Nghiệm thu trên ứng dụng | Chạy mới cùng ảnh và điều kiện với SpaceSift bật và tắt, xác nhận dữ liệu tới AI. Kiểm tra tự lưu, mở lại, hiển thị và đo kích thước. Mẫu chuẩn Ø140 đạt 4/4 khối. Kiểm tra riêng mẫu thân liền quai và vòi với nắp rời theo hai khối. Báo IoU bốn góc và thể tích, đối chiếu bình hoa, chai, ly với mốc trước sửa theo tiêu chí đợt 5. | partial | 01/01/2027. Cặp bổ sung 4/4, mẫu liền 2/2. Còn thiếu xác nhận đầu vào SpaceSift tại nhà cung cấp, tự lưu và hiển thị trên UI. Cặp đầu còn lỗi lắp. |

### Kết quả 5D ngày 01/01/2027

Tệp trong `target/test-reports/cad-3way/stage5d/` gồm QA-5D-*.json, *.scores.json, *.mscad và shapes.json. Bốn ảnh, gpt-6.3-astra low, API 7878. IoU theo %, góc nâng 25°, thể tích voxel 1 mm so với STEP chuẩn. Mỗi chế độ một lần cho mỗi đề.

| Mẫu | 20° | 110° | 200° | 300° | TB | Thể tích |
|---|---:|---:|---:|---:|---:|---:|
| Off 8188ddec | 87,58 | 94,07 | 86,32 | 88,87 | 89,21 | 43,03 |
| Auto 374e3bfc | 88,56 | 93,41 | 82,85 | 87,16 | 88,00 | 32,76 |
| Integral off c08fdf91 | 87,86 | 96,32 | 86,63 | 91,10 | 90,48 | 27,60 |
| Integral auto 101f1bd5 | 85,02 | 95,74 | 83,50 | 89,36 | 88,41 | 41,90 |
| Two, phát lại 5C3 build 79a552b3 | 90,93 | 93,57 | 81,69 | 87,34 | 88,38 | 23,19 |

Cặp đầu Ø140 có 4 khối nhưng bản nháp còn giao quai và vòi với thân sau một lượt yêu cầu sửa. check.mjs kiểm tra dựng và mở tệp riêng, không thay cho kiểm tra lắp ráp của live.mjs. Cặp bổ sung chỉ rõ integral, mỗi bản 4 khối Ø140, không lỗi lắp, không gọi sửa. Off 50,82 s, 30161/2087 token vào/ra, cụm 234,131 × 140 × 154,3 mm. Auto 64,90 s, 32697/2307 token, 231,659 × 140 × 149,5 mm. Cả hai stage/apply/open thành công, mở lại MSCAD khớp kích thước và thể tích. Auto chỉ xác nhận chế độ yêu cầu. Edge không tải được trang. Chưa kết luận tác động riêng của SpaceSift.

Mẫu Two mở lại đủ thân liền và nắp Ø94. Bình hoa Ø92 × 150, chai Ø70 × 190, ly Ø86 × 95 mm trước và sau như nhau, mở lại đạt, thể tích khớp công thức trong sai số số thực.

## Đợt 5C.3 — 01/01/2027

Chạy bộ thử Node 24.15.0 qua API cục bộ cổng 7878 và thư viện Web. Dùng bản sao 5c1.json, tạo lỗi có chủ đích, gpt-6.3-astra low, gửi trực tiếp bốn ảnh gốc. Nhật ký Codex mỗi phiên có bốn input_image. Thời gian từ POST /api/chat đến hết luồng, không tính tải ảnh hoặc dựng hình. Các tệp bên dưới nằm trong target/test-reports.

| Ca | Lượt sửa | Token vào (cache) / ra | Giây | Kết quả |
|---|---:|---:|---:|---|
| QA-5C3-compile-525412ee | 1 | 28.571 (0) / 531 | 33,052 | Bổ sung integral, uncertain và sequence rồi biên dịch lại, 2/2. |
| QA-5C3-build-79a552b3 | 1 | 29.520 (11.904) / 304 | 15,329 | Khép biên dạng nắp bị bỏ close, từ 1/2 lên 2/2. Thân giữ nguyên dữ liệu, kích thước và thể tích. |
| QA-5C3-control-d913d7de | 0 | 0 / 0 | — | Lệnh nguyên vẹn đạt 2/2. |

- qa5c3.mjs ghi .json gồm quyết định giới hạn, prompt, phản hồi và token. Giữ R=40, Gap=0,5, Lip=6, Seat=112. Kích thước đo 226,25 × 140 × 150 mm. Một lần thử tải ảnh sai định dạng trả 400 trước khi gọi AI, sau sửa cả tám ảnh tải thành công.
- STEP đọc lại ban đầu mất núm từ Z=128,6893. Ca tối giản revolved_arc_at_pole_survives_step_import thất bại trước sửa (5c3-red.log). Đổi cung chạm trục Revolve sang spline hữu tỉ chính xác. Phát lại hai doc bằng Rust mới, ghi .frames và chạy qa5c3-export.mjs qua bộ xuất và đọc STEP của ứng dụng. Cả hai .verified.json xác nhận lưới đủ hai phần, cao 150 mm, sai số biên dưới 0,2 mm. Mở .mscad và dựng lại đạt sai số biên dưới 0,001 mm và thể tích dưới 0,01 mm³.
- Cargo 1.94.1 native-step đạt 91 bài CAD, 14 bỏ qua (5c3-cad.log). Hai ca kiểm tra xuất đạt (5c3-export.log). Không khởi động lại ứng dụng đang chạy. Kiểm tra giao diện, tự lưu và so sánh SpaceSift thuộc 5D.

## Đợt 5B — 01/01/2027

- Phát lại bản gốc target/test-reports/cad-3way/reply-mscad2.txt qua bộ biên dịch và API kiểm tra lắp ghép. OCCT đo quai giao thân 1475,9068 mm³ và vòi giao thân 1470,1321 mm³. Cùng lượt, vòi còn có lỗi COVERAGE ở bước khoét 3, thiếu 314,1593 mm² theo quan hệ opening đã khai báo. Không tự đổi quai hoặc vòi thành embed.
- Sửa kết luận ban đầu về nắp. Lát cắt tại vành chỉ có 16,73% vật liệu vì nắp có vòm rỗng. BE kiểm tra phần không gian bên dưới có thông ra ngoài hay không. Khoang kín không bị tính là lỗ xuyên. Đây là kiểm tra hình học, không chứng nhận độ kín nước.
- Đối chứng OCCT gồm nắp khoét lõm, lỗ xuyên bán kính 1 mm (báo thiếu π mm² ở bước 2), hở mép và lỗ thông gió. Mối embed phải tiếp xúc trực tiếp với đúng chi tiết đỡ. Mẫu cách chi tiết đỡ 10 mm bị phát hiện dù vẫn chạm khối trung gian. Cùng phần giao 100 mm³ được chấp nhận với embed và báo lỗi với contact.
- Nhật ký cục bộ target/test-reports/5b-red.log và 5b-green.log. Bốn bài trọng tâm đạt, gồm replay_stage5b_assembly. Web chỉ nhận và hiển thị số đo của BE. TypeScript đạt, Node 24.15.0 chạy web/scripts/test-assembly.mjs đạt 3/3 và thử phản hồi giả có cả thể tích giao lẫn diện tích thiếu.

## Đợt 5A — 01/01/2027

- Mốc mới trước sửa trên cùng BE cổng 7878, target/dev-run/ai-hub.exe SHA-256 8F8787D516D9CD2E3BB6D0D5CB7600BA9434270FA0FBAD0467D531AB54045AAE. Mở và dựng lại ba tệp trong target/test-reports/cad-3way/stage5. Vase.mscad Ø92 × 150 mm, 106045,5072 mm³. Bottle.mscad Ø70 × 190 mm, 114561,3177 mm³. Cup.mscad Ø86 × 95 mm, 79549,3148 mm³. Khớp shapes.json, không thay thế mốc lịch sử trước đợt 5.
- Cargo 1.94.1, ai-hub 0.1.51, mã nền 78d6092 có thay đổi cục bộ. Hai ca mới thất bại trước sửa (target/test-reports/5a-red.log). Sau sửa, cargo test --locked --features native-step --bin ai-hub api::cad:: -- --test-threads=1 đạt 88, lỗi 0, bỏ qua 11 (5a-tests.log).
- Chạy riêng replay_stage5a_commands với --ignored --nocapture (5a-replay.log). Đầu vào giữ nguyên trong target/test-reports gồm cad-3way/reply-mscad2.txt (nap, nét 8) và teapot160-command.json (body, nét 3). So khớp toàn bộ nét với khai báo chuẩn, kiểm tra lệnh gốc không đổi. Đây là kiểm tra biên dịch, chưa xác nhận lắp ghép hay giao diện. Không tự suy diễn danh sách cấu tạo.

## Đợt 5 — 01/01/2027

Thư mục thử riêng `target/test-reports/cad-3way/stage5/`. Mỗi cặp dùng cùng bốn PNG gốc, gpt-6.3-astra low, yêu cầu giống nhau trong cặp, tối đa ba lượt sửa. STEP chuẩn chỉ dùng khi chấm. Không dùng kết quả phát lại thay cho tỷ lệ thành công trực tiếp.

- Đề gốc, cả hai chưa tự lưu. Off gặp Bézier có ba điểm điều khiển. Auto dựng 1/2, lỗi INVALID_OPERATION ở curvedrod bước 3. Trang tải lại làm mất nhật ký Auto đầu, còn ảnh end-mscad-spacesift.png.
- Đề bổ sung chỉ định bốn phần, Revolve, Bézier hai điểm điều khiển và CurvedRod riêng. Off (a06d6b30-1754-47fa-9f39-7aebcd3ef982) dựng được bản nháp 4/4, chưa apply. Auto (b81ab68b-7885-4122-8542-17ead2c6922c) dùng hết ba lượt sửa cùng tham chiếu sai nét 5 thay cho nét 4 trên bốn ảnh. Hai nhật ký live-mscad-*.json xác nhận cad_mode off/auto. Không đọc được nhật ký nhà cung cấp để xác minh SpaceSift thực sự gửi dữ liệu.
- Sửa compiler Rust dùng lại chỉnh số nét khi tham chiếu trùng hoàn toàn trên cùng thân, cùng bước, không có end hay dịch điểm. Phát lại lệnh và phản hồi thật bằng replay_photo_outline_pair, không thêm phản hồi. Off cần 2 lượt, Auto cần 1. check.mjs dựng, đóng gói, mở lại và so thể tích, hộp bao mỗi chi tiết. Hai tệp replay-only.mscad và replay-spacesift.mscad đều có 4 khối, thân rộng 140,0000002 mm.

| Chỉ số sau phát lại | Off | Auto |
|---|---:|---:|
| Sai lệch đường bao 20° (1 − IoU) | 10,78% | 9,76% |
| 110° | 6,12% | 3,71% |
| 200° | 14,73% | 12,99% |
| 300° | 11,92% | 8,27% |
| IoU 2D trung bình | 89,11% | 91,32% |
| IoU thể tích 1 mm | 30,99% | 24,38% |
| IoU thể tích 3 mm | 31,02% | 23,24% |

Chiếu trực giao góc nâng 25°. Thể tích dùng lưới tam giác OCCT từ STEP, căn tâm hộp bao XY và đáy Z, giữ nguyên hướng và tỷ lệ. Lưới 1 mm ước lượng mẫu chuẩn 345876 mm³ so với 346994 mm³. Không so trực tiếp với score.py cũ dùng CadQuery/VTK, căn trọng tâm và tìm góc xoay. Một cặp có số đo không đủ kết luận quan hệ nhân quả.

shapes.mjs kiểm tra ba mẫu tổng hợp bằng công thức nón cụt và mở lại tệp, bình hoa Ø92 × 150, chai Ø70 × 190, ly Ø86 × 95 mm. Không có mốc AI cũ của ba mẫu. Cargo native-step api::cad:: đạt 84, lỗi 0, bỏ qua 10, chạy riêng replay_photo_outline_pair đạt. Cần chạy lại trên ứng dụng đã cập nhật BE, xác minh nguồn dữ liệu và so với mốc cũ khi có.

## Đợt 4 — 01/01/2027

- Rust tại `project_build/silhouette/views.rs` chiếu trực giao lưới OCCT, giữ tỷ lệ hai trục, đối chiếu đường bao ở 128 × 128. Bốn ảnh có nhãn phương vị dùng chung góc nâng ước lượng. Nếu thiếu nhãn, BE tìm hướng theo từng ảnh. Giữ góc cố định cho bản sửa. Cam là vùng thiếu, xanh là vùng thừa, xám đậm là phần trùng. Nếu không có đúng bốn ảnh hoặc không xác định được đường bao tin cậy, dùng lượt duyệt ảnh cũ.
- Chỉ chuyển bản có IoU trung bình tăng sang bước duyệt lưu. Vẫn kiểm tra kích thước, khối và biên dạng đã khóa. Điểm này đo hình chiếu 2D, không đo thể tích. Có thể một góc giảm dù trung bình tăng.
- Thử bỏ và khôi phục quai từ tài liệu đã lưu, dùng bốn PNG gốc trong `target/test-reports/cad-3way/teapot`. Góc nâng ước lượng 25°. Không dùng STEP chuẩn làm đầu vào.

| Phương vị | Thiếu quai | Đủ 4 phần |
|---|---:|---:|
| 20° | 70,59% | 87,27% |
| 110° | 94,88% | 94,37% |
| 200° | 67,75% | 83,07% |
| 300° | 88,61% | 89,71% |
| Trung bình | 80,46% | 88,61% |

- Cargo 1.94.1 native-step CAD và SpaceSift đạt 96, lỗi 0, bỏ qua 12. Chạy riêng nhóm views, replay ấm và web_client_native đạt 5/5, gồm ca mới không nhãn và 68 bài Web tích hợp. Node 24.15.0 reply-preview và test-ai-cad đạt 44. TypeScript đạt. Kiểm tra chọn bản tốt hơn bằng phản hồi AI mô phỏng. Chưa chạy lại AI thật từ ảnh hoặc kiểm tra trực quan trên ứng dụng.

## Đợt 3 — 01/01/2027

- BE ưu tiên chi tiết có mục tiêu kích thước, dùng Revolve làm gợi ý khi sửa nếu thiếu mục tiêu, giữ thứ tự phụ thuộc. Web chuyển danh sách lỗi liên quan cho AI, giới hạn bản sửa ở chi tiết đang xét và chuyển sang lỗi độc lập khi AI trả null. BE vẫn giới hạn ba lượt. Bản nháp ghi tên các phần lỗi hoặc chờ lắp theo đúng lần dựng được giữ lại.
- web/scripts/test-cad-exports.mjs thử hai biên hở 1 mm trên bộ bốn chi tiết tổng hợp, đặt thân cuối danh sách. OCCT dựng thật, phản hồi sửa được mô phỏng. Hai khối đúng dùng lại nguyên kết quả, khi sửa đủ thì thân Ø140 mm. Khi bỏ qua thân, kết quả 3/4. Không thử Loft vì chưa có căn cứ bảo toàn biên dạng. Không nới khóa tham số.
- Cargo native-step api::cad:: đạt 82, lỗi 0, bỏ qua 8. Chạy riêng web_client_native (68 bài Web đạt) và replay_revolve_teapot đều đạt. Thân ấm gốc rộng 140,0000002 mm theo Y. TypeScript đạt. Chưa gọi AI thật từ ảnh hoặc xem thông báo bản nháp trên giao diện.

## Đợt 2D — 01/01/2027

- OCCT kiểm tra giới hạn XYZ và thể tích dương hữu hạn từng khối. BE trả solidCount theo chi tiết khi dựng mới. Khi so sánh hai phiên bản dựng hợp lệ trong lượt sửa, BE kiểm tra số khối theo ID. Không đồng nhất số chi tiết expect.count với số khối.
- Hai mẫu 30 × 10 × 5 mm có 1 và 2 khối. Kiểm tra phát hiện thay đổi theo cả hai chiều và từ chối kích thước yêu cầu 40 × 10 × 5 mm. OPEN_PROFILE và DISCONNECTED_STROKE có errorMm khi đo được. Bản ấm cũ có 4 chi tiết, mỗi chi tiết 1 khối, thân Ø140 mm trong sai số 0,00001 mm. Thử hở nét 5 báo độ hở trên 0,19 mm.
- Cargo 1.94.1, native-step api::cad:: đạt 82, lỗi 0, bỏ qua 8. Chạy riêng replay_revolve_teapot, web_client_native và solid_cache::load_and_eviction đều đạt. Còn 5 bài về dữ liệu cục bộ và benchmark chưa chạy. mutis-cad đạt 2/2. Node kiểm tra lưu Bézier và sửa Sketch đạt 2/2. Chưa chạy AI từ ảnh.

## Đợt 2C — 01/01/2027

- Rust chuyển `bezierTo` với hai điểm `controls` và điểm cuối `to` thành nét `bezier`. OCCT dựng cạnh Geom_BezierCurve. AI nhận hướng dẫn chọn cung, Bézier, Revolve, Loft và CurvedRod trong ai-cad.ts và mutis-commands.md.
- OCCT đo mẫu đùn 10 × 6 × 5 mm, 240 mm³. Mẫu xoay Ø11 × 12 mm, 950,017618 mm³. Sai số kích thước dưới 0,00001 mm. Kiểm tra đầu vào thiếu điểm điều khiển, vượt phạm vi và trùng hai đầu.
- Cargo native-step api::cad:: đạt 81, lỗi 0, bỏ qua 8. Chạy riêng replay_revolve_teapot trong nhóm bỏ qua đạt 4/4, thân rộng 140,0000002 mm. Node test Bezier đạt lưu/mở, xem trước và đối xứng. Chưa thử AI từ ảnh hoặc thao tác trực tiếp trên giao diện.

## Đợt 2B — 01/01/2027

BE mở rộng `moveTo`, `lineTo`, `threePointArc` (via, to) và `close` trong program thành line/arc chuẩn trước khi lưu. Chuỗi dùng tọa độ số. Với biểu thức hoặc ràng buộc dùng nét tường minh. Đã thử cung ±270°, hai biên, đóng biên đã kín, điểm trùng, thẳng hàng và thiếu điểm đầu. Chưa chạy lại AI từ ảnh.

## Đợt 2A — 01/01/2027

- Kiểm tra lại bằng Cargo 1.94.1. `cargo test --locked --features native-step --bin ai-hub api::cad:: -- --test-threads=1` đạt 77, lỗi 0, bỏ qua 8. Trong 8 bài đó, chạy riêng `replay_revolve_teapot` đạt. `cargo test --locked -p mutis-cad` đạt 2/2.

- Quyết định cho MSCAD: xử lý hình học ở BE. Đã bỏ logic 2A khỏi Web. Rust `crates/mutis-cad/src/kernel/revolve.rs` hiệu chỉnh bản gửi OCCT cho chuỗi đoạn thẳng–cung–đoạn thẳng, tối đa 0,01 mm và 2% chiều dài mỗi nét liên quan. Chỉ chỉnh góc tại cực nếu tâm và đoạn cuối nằm trên trục. Giữ nguyên tài liệu gốc và SpaceSift.
- BE: `cargo test --locked --features native-step --bin ai-hub replay_revolve_teapot -- --ignored --nocapture` đạt với bộ ảnh thử đã lưu dưới dạng tài liệu JSON. Dựng riêng thân và đủ bốn phần, bề rộng thân theo Y 140,0000002 mm. Điểm khóa và khe hở 0,2 mm không bị tự nối. Hai kiểm thử kernel đạt. Các số liệu Web bên dưới là lịch sử trước khi chuyển sang BE.
- Trong `target/test-reports/cad-3way/`, chạy `node verify2a.mjs` với máy chủ 7878. Kết quả `stage2a.log` có 4 khối thể tích dương, chiều rộng Y thân 140,0000002 mm. `stage2a-0.step` mặt trụ #186 R70. Dựng lại với cache đạt. Dịch nét 5 thêm 0,2 mm báo DISCONNECTED_STROKE đúng vị trí.
- Node 24.15.0, MSCAD_LOCAL=1 và MUTIS_CAD_TEST_URL=http://127.0.0.1:7878. Hai bộ test-mscad.mjs và test-cad-program.mjs đạt 31/31 với --test-concurrency=1. Một lần chạy song song lỗi live OCCT, chạy riêng đạt. TypeScript đạt với --incremental false.

## Đợt 1 — 01/01/2027

- Phiên gốc `4c675a18-b848-4157-b99c-949ccc2688ad`, nhật ký tại `tokens.files[0]` của kết quả. Ba lượt nhận cùng 4 ảnh theo thứ tự (tiền tố SHA-256 của image_url là 5cda9beba, b7dfdcc8e, a89c0897b, 4b5f9893e). Lượt dựng có 4 bộ SpaceSift 2D gồm cạnh, màu và độ gần tương đối. Không suy ra mức AI sử dụng. Lượt sửa chỉ được báo thân nét 5, không có khối gợi ý SpaceSift 2D, trả về null.
- Chạy lại bằng `node stage1.mjs` trong `target/test-reports/cad-3way/` với MSCAD cổng 7878, xem `stage1.log`. Tài liệu gốc dựng 2/4. Khi chỉ chạy Revolve, cả hai lỗi DISCONNECTED_STROKE ở bước 1, trước khi cắt. Đổi trục riêng không giải quyết. Khoảng cách đầu cung tới nét kế tiếp của thân tại nét 5 và 12 là 0,002763 và 0,002462 mm, của nắp tại nét 8 và 10 là 0,005985 và 0,000627 mm.
- Đối chứng trên bản sao trong bộ nhớ. Nối đầu nét sau vào cuối cung cho 3/4, nắp báo UNKNOWN. Cung núm vượt trục 0,000165 mm. Tính lại góc quét để kết thúc trên trục và nối lại cho 4/4, không có lỗi kể cả khi bật các bước cắt. Chưa kiểm định độ giống, dung sai tổng quát hoặc sửa mã ứng dụng.
