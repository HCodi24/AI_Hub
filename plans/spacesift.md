# Kế hoạch SpaceSift

**Mục tiêu** — Từ một ảnh màu thông thường, cung cấp cho AI bằng chứng về vị trí và hình dáng để AI dựng mô hình có thể chỉnh sửa bằng MSCAD. Người dùng không cần chụp nhiều góc, dùng cảm biến chiều sâu hay chuẩn bị bản đồ độ sâu.

**Phạm vi đầu tiên** — Một món đồ nội thất chính trong ảnh, ưu tiên ghế, bàn và kệ. Chạy cục bộ trên Windows với CPU trước. Cuối giai đoạn 3 phải có công cụ độc lập. Cuối giai đoạn 5 phải biết công cụ có giúp AI dựng đúng hơn hay không. Các ngưỡng dưới đây là mục tiêu nghiệm thu, chưa phải kết quả đo.

**Yêu cầu bắt buộc** — Viết SpaceSift bằng Rust trong `C:\GitHub\SpaceSift`. Phân phối `spacesift.exe` cùng thư viện suy luận cần thiết và quản lý trọng số riêng. Người dùng không cần cài Rust, Python, Node.js hoặc GPU để chạy bản CPU. Trong `C:\GitHub\AI_Hub`, chỉ sửa mã tích hợp từ giai đoạn 4. Việc lưu kế hoạch và chạy đường cơ sở không thay đổi mã ứng dụng.

## Theo dõi thực hiện

| Số | Giai đoạn | Tiêu chí hoàn thành | Trạng thái | Bằng chứng |
|---:|---|---|---|---|
| 1 | Chuẩn bị ảnh và đo kết quả gốc | Chọn 30 ảnh có quyền sử dụng, chia 10 ảnh phát triển và 20 ảnh kiểm tra theo vật thể. Ghi nhãn vùng, cặp gần–xa, chi tiết bị che, tỷ lệ thật và số bộ phận thấy được. Chạy MSCAD với ảnh gốc, lưu cấu hình, lệnh và kết quả kể cả lần dựng lỗi. | partial | SpaceSift/eval/ có 30 ảnh The Met CC0, manifest.csv, annotations.csv, pairs.csv và README.md. Tập test có 120 cặp rõ và 20 cặp mơ hồ. Kiểm thử kỹ thuật MSCAD đạt 36/36 tuần tự. Đối chứng AI 0/30, chưa lưu reports/baseline.md. |
| 2 | Tạo máy chủ MCP độc lập | Biên dịch dự án Rust thành spacesift.exe, khởi chạy qua stdio, trả phiên bản khi initialize, liệt kê và gọi được công cụ đọc ảnh. Kiểm thử JPEG, PNG, WebP, xoay EXIF, ảnh hỏng, quá giới hạn, đường dẫn ngoài quyền và hai phiên độc lập. Chạy được khi không có MutiS. | done | C:\GitHub\SpaceSift có Cargo.lock, src/main.rs, src/photo.rs, tests/stdio.rs và README.md. Bản Windows 0.1.0 chạy độc lập. Đạt 7/7 bài MCP trên cả debug và release, gồm 30/30 JPEG đúng kích thước. |
| 3 | Ước lượng chiều sâu từ RGB | Chạy một mô hình cục bộ, trả bản đồ tương đối đúng chiều và kết quả so sánh hai vùng, có thể báo chưa đủ dữ liệu. Kiểm thử chiều gần–xa trên ảnh có nhãn. Ghi độ chính xác, tỷ lệ trả lời, thời gian khởi động, thời gian chạy lại và RAM. Thử mất mạng sau khi cài trọng số. | done | SpaceSift 0.2.0, C:\GitHub\SpaceSift\reports\depth.md và depth-test.json. CPU, 112/112 câu khớp nhãn với độ phủ 112/120, từ chối 19/20 cặp mơ hồ. Kiểm thử hủy, chạy lại ngoại tuyến và cache đạt. Debug và release đều đạt 12/12. |
| 4 | Cho AI gọi SpaceSift trong MutiS | Đăng ký máy chủ cục bộ, chuyển đúng ảnh tham chiếu đã xác thực và cung cấp công cụ xem vùng, so sánh gần–xa. Xác minh nhật ký gọi thật trên một nguồn API và một nguồn CLI hỗ trợ MCP. Kiểm tra đổi chat, đổi ảnh, gửi lại, tắt tiện ích, hủy và hết giờ. | partial | Đã kiểm thử quyền, cả 3 công cụ, hủy và hết giờ. Bộ kết nối API và Codex CLI gọi SpaceSift thật, qua cả 4 ca dùng được và dự phòng. Phản hồi AI do máy chủ thử nghiệm cục bộ tạo. Còn xác minh mô hình thật tự chọn công cụ trên hai nguồn. Xem nhật ký mục 4. |
| 5 | Kiểm chứng hiệu quả với MSCAD | Dùng dữ liệu SpaceSift trước khi sinh lệnh. Tận dụng lượt xem lại bốn góc, giữ riêng ảnh gốc và ảnh dựng. Chạy đối chứng trên 20 ảnh giữ lại, kiểm tra mở lại và chỉnh sửa mô hình. Lưu báo cáo theo từng ảnh và kết luận đạt hay cần sửa theo tiêu chí bên dưới. | partial | Ghế dev 14919 đã dựng, xem bốn góc, sửa, lưu, mở lại, đổi T và hoàn tác. Đã kiểm tra 20 SHA-256. GPT-6.2-Sol medium đã dựng 10/40 lượt (5 A, 5 B). Có đủ hai bản cho 1/20 ảnh (203842), đã tự động xem lại và mở lại cả hai. Chưa chấm ẩn danh. Dừng lô để tiết kiệm token theo yêu cầu. Xem SpaceSift/reports/mscad-ab.md. Đợt riêng sau cải tiến 15597 và 197339 đạt 2/2 có, 1/2 không. Không gộp lô cũ. Xem SpaceSift/reports/pairs-15597-197339/README.md. |
| 6 | Bổ sung phân tích hình học theo lỗi thực tế | Dựa trên báo cáo giai đoạn 5, chọn lỗi phổ biến nhất. Thử tách bộ phận, khớp trục hoặc tái chiếu vùng nhìn thấy với mô hình dự đoán hình học phù hợp. So sánh trước và sau trên ảnh mới, ghi rõ miền áp dụng, sai số và quyết định giữ hay bỏ. Nếu không cần mở rộng, ghi quyết định cùng số liệu thay cho triển khai. | partial | Đã thử đo biên 2D và đối chiếu bốn góc trên hai bản kệ 203842 (A3–A4). Chưa có thống kê lỗi đủ mẫu và kiểm chứng trước/sau trên ảnh mới. Đã nhận review_2d cả hai ảnh mới, chưa tách riêng tác động của đo biên.  Th? 17 ?nh ?? c? nh?n, b? l??i 8?8 do sai 4/12 c?u tr? l?i r?. Xem reports/geometry.md. Ch?a c? ?nh ho?n to?n m?i v? ph?p ?o CAD ??u cu?i. |
| 7 | Đóng gói và phân phối như DocSift | Sau khi đạt tiêu chí phát hành, kiểm tra quyền phân phối mã và trọng số, tạo gói Windows có phiên bản và mã kiểm tra. Thử cài sạch, tải trọng số, kiểm tra phiên bản, cập nhật, quay lui, tắt và gỡ từ MutiS. Xác minh hoạt động ngoại tuyến sau cài đặt và chạy lại kiểm thử hồi quy. | partial | Gói nội bộ 0.2.0, DLL độc lập và API quản lý đã thử. Xem reports/spacesift-package.md. Còn tiêu chí giai đoạn 5, quyền phân phối, tải mạng, hai phiên bản thật, desktop và Windows sạch ngoại tuyến. |

## Bốn cải tiến sau thử nghiệm kệ 203842

| Số | Hạng mục | Tiêu chí | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| A1 | Giảm token và tranh chấp | Xếp hàng, gộp so sánh, đo token ngoài cache tăng tối đa 10% | partial | Tối đa 8 cặp/lần. shelf_review_and_queue đạt 2 lô 4 yêu cầu đọc đồng thời. Bàn 197339 tự động 57.043 token ngoài cache, giảm 5,8% so với gọi MCP (60.529), cao hơn 20,0% so với tắt (47.529). Chưa đạt mục tiêu. |
| A2 | Ưu tiên ảnh gốc | Lời nhắc dựng và sửa giữ chi tiết, giới hạn gọi | done | cargo test --locked --offline spacesift đạt 4, thử riêng spacesift_local_providers -- --ignored đạt 1 với API và CLI mô phỏng phản hồi. Giới hạn 1 lần hỏi thêm mỗi ảnh qua lời nhắc. |
| A3 | Hình học | Trích biên và trục ảnh, kiểm tra mẫu biết trước | done | geometry::rectangle_and_blank kiểm tra cạnh ngang/dọc trên ảnh chữ nhật, ảnh trống và biến dạng tỷ lệ. Chỉ đo hình chiếu 2D, nền và bóng có thể gây sai lệch. |
| A4 | Đối chiếu | So biên với từng góc dựng, báo sai lệch và kiểm tra hai bản kệ | done | SpaceSift cargo test --release --locked --offline -- --include-ignored --nocapture đạt 14/14, Rust 1.94.1. Chính diện 203842 không/có SpaceSift cũ lệch tỷ lệ rộng/cao −1%/−13%, khoảng cách biên trung bình 0,4%/5,2% theo chiều ngang đã chuẩn hóa. Không khớp camera tự động, chưa đánh giá bản dựng mới. |

## Kích hoạt SpaceSift trong MSCAD

| Số | Tên | Tiêu chí | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| B1 | Chọn chế độ | Tắt, tự động theo ảnh CAD, thủ công từng yêu cầu. Chat thường không nạp công cụ | done | node web/scripts/test-spacesift-mode.mjs đạt 9/9. spacesift_requires_cad_opt_in_and_reference đạt. Mặc định tự động trên trình duyệt, thủ công ghi “dùng SpaceSift”. |
| B2 | Phân tích trước | Rust gửi tóm tắt, dùng lại theo ảnh và chat, giữ ảnh gốc khi lỗi | done | spacesift_local_providers đạt với ảnh 14919, lưới 4×4, dùng lại khi không thể mở tiến trình mới, chat khác không dùng được. Tối đa 32 tóm tắt RAM. API và CLI dùng phản hồi mô phỏng. |
| B3 | Kiểm tra | Thử phân luồng, bộ nhớ đệm và build web | done | Rust 1.94.1 cargo test --locked --offline spacesift và bài tích hợp riêng đạt 6/6. SpaceSift release 13 bài mặc định và shelf_review_and_queue đạt. Node 24.15.0 npm run build và 9 ca phân luồng đạt. GPT-6.2-Sol Medium qua bộ thử Rust riêng trên bàn 197339, 369,1 giây, lưu và mở lại 39 chi tiết sau khi bản sửa nẹp yếm lúc xem lại bị lỗi. Chỉ 3/16 ô chiều sâu có giá trị. Xem SpaceSift/reports/auto-197339. Chưa thử giao diện đang chạy. |

## Phân chia trách nhiệm

- **C:\GitHub\SpaceSift** chứa máy chủ MCP, bộ đọc ảnh, suy luận, phép so sánh, bộ kiểm thử độc lập và quy trình đóng gói. Lệnh khởi chạy dự kiến là `spacesift serve` qua stdio. Trả giao thức trên stdout và ghi chẩn đoán không chứa ảnh sang stderr. Giữ mô hình tách khỏi chương trình để không tải lại khi cập nhật ứng dụng.
- **C:\GitHub\AI_Hub** quản lý tiện ích, cấp quyền ảnh cho từng lượt, chuyển kết quả cho AI và giữ luồng MSCAD hoạt động khi thiếu SpaceSift. MutiS quản lý ảnh, hồ sơ chat và quyền truy cập. SpaceSift không cần đọc cơ sở dữ liệu chat.
- **AI** chọn vùng cần hỏi, suy luận cấu tạo, ghi rõ kích thước giả định và sinh lệnh MSCAD. **MSCAD** dựng, kiểm tra và lưu hình học. SpaceSift không thay đổi bản vẽ.

## Chi tiết triển khai và bàn giao

Các đường dẫn bàn giao bên dưới tính từ gốc SpaceSift, trừ khi ghi rõ AI_Hub. Không đưa ảnh riêng tư, trọng số hoặc thông tin đăng nhập vào Git. Khi không được phép phân phối ảnh, lưu mã định danh, nguồn và cách tái lập hợp lệ.

### 1. Chuẩn bị ảnh và đo kết quả gốc

- Chọn 30 vật thể khác nhau. Mỗi ảnh dùng cho AI chỉ có một góc nhìn. Cả hai tập cần có ghế, bàn, kệ, ảnh chính diện, ảnh xiên, bộ phận mảnh và phần bị che. Hai ảnh cùng vật thể không được nằm ở hai tập khác nhau.
- Lập danh mục gồm mã ảnh, nguồn, quyền sử dụng, kích thước ảnh sau xoay, nhóm phát triển hoặc kiểm tra. Tách nhãn chấm điểm khỏi ảnh gửi cho AI. Xác nhận tỷ lệ thật bằng kích thước đã biết hoặc số đo độc lập. Nếu không xác minh được, thay ảnh cho tiêu chí đó.
- Đánh dấu các vùng cần so sánh, thứ tự theo chiều sâu camera, phần bị khuất và các bộ phận bắt buộc phải có. Ghi riêng trường hợp không thể phân biệt. Chuẩn bị ít nhất 100 cặp rõ trên 20 ảnh kiểm tra và một nhóm mơ hồ riêng.
- Chạy luồng MSCAD hiện hành khi chưa có SpaceSift. Lưu phiên bản AI, lời yêu cầu, cấu hình, lệnh CAD, ảnh bốn góc nếu dựng được, lỗi, thời gian và số lượt sửa. Giữ kín kết quả 20 ảnh kiểm tra đến lúc đối chứng.
- **Bàn giao** — Danh mục và quy tắc chấm trong `eval/`, báo cáo gốc `reports/baseline.md`. Bản ghi thiếu hoặc dựng lỗi phải xuất hiện trong báo cáo.

**Ghi nhận ngày 28/12/2026** — Đã mở xem 30 JPEG, kiểm tra 30 mã vật và SHA-256 khác nhau, số đo từ danh mục The Met, hướng EXIF, kích thước, biên vùng và các cặp không trùng. Có 12 ghế, 10 bàn và 8 kệ hoặc tủ sách. Nhãn gần–xa dựa trên quan sát ảnh, chưa có người thứ hai xác nhận. Dữ liệu nằm ở `C:\GitHub\SpaceSift\eval`.

Tại AI_Hub `ea75fde`, Node v24.15.0, đặt `MUTIS_CAD_TEST_URL=http://127.0.0.1:7878` và `MSCAD_LOCAL=1`. Lệnh `node --test --test-concurrency=1 web/scripts/test-ai-cad.mjs web/scripts/test-cad-program.mjs web/scripts/test-mscad.mjs` đạt 36/36, không bỏ qua. Khi chạy song song có một lỗi HTTP 503 tại `/api/step-engine` trong `test-mscad.mjs:69`. Đây là thử nghiệm với lệnh mẫu, không chấm điểm AI từ ảnh. Phiên này thiếu MutiS delegation protocol để giao các ảnh cho worker độc lập theo model-eval. Cần chạy nhánh A với phiên sạch cho từng ảnh và lưu báo cáo. Yêu cầu ghi báo cáo riêng vào `reports/` đã bị từ chối.

### 2. Tạo máy chủ MCP độc lập

- Khởi tạo một dự án Cargo, khóa phụ thuộc bằng `Cargo.lock`. Dùng [Rust SDK của MCP](https://github.com/modelcontextprotocol/rust-sdk) với `rmcp`, Tokio và Serde. Ưu tiên thư viện `image` cho giải mã ảnh. Chỉ thêm thư viện hình học khi có phép tính cụ thể cần dùng.
- Triển khai `spacesift --version` và `spacesift serve`. Kiểm tra `initialize`, `tools/list`, `tools/call` bằng tiến trình thật. Cho phép kiểm tra phiên bản mà chưa cần tải trọng số hoặc khởi động bộ suy luận.
- Đọc đúng tệp được cấp quyền, giới hạn kích thước trước giải nén, xử lý hướng EXIF rồi chuẩn hóa RGB. Thử tệp giả đuôi ảnh, ảnh hỏng, ảnh quá lớn, liên kết ra ngoài quyền và dùng mã ảnh của phiên khác.
- Ở mốc này, `analyze_image` có thể trả thông tin ảnh với trạng thái chưa có mô hình. Không tạo giá trị chiều sâu giả. Kiểm thử lỗi một yêu cầu không làm hỏng yêu cầu tiếp theo.
- **Bàn giao** — Mã Rust, kiểm thử giao thức, ảnh mẫu được phép phân phối, hướng dẫn chạy độc lập và kết quả build trên Windows.

**Kiểm chứng ngày 28/12/2026** — Tại `C:\GitHub\SpaceSift`, Cargo và Rust 1.94.1. `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings` và `cargo build --release --locked` đều đạt. `cargo test --locked` và `cargo test --release --locked --test stdio` cùng đạt 7/7, không bỏ qua. `target\release\spacesift.exe --version` trả `spacesift 0.1.0`. Đã thử initialize, tools/list, tools/call bằng tiến trình thật, ảnh CC0, EXIF xoay 90°, sai định dạng, tệp hỏng, giới hạn kích thước, liên kết thư mục Windows, cách ly phiên và phục hồi sau lỗi. Công cụ chỉ nhận ID do ứng dụng chủ cấp, tối đa 4 tệp trong phiên. Trường `depth_status=model_unavailable` phản ánh chưa có mô hình chiều sâu. Kết quả kiểm tra 30 JPEG chỉ xác nhận giải mã và kích thước, không tính vào đối chứng AI giai đoạn 1.

### 3. Ước lượng chiều sâu từ RGB

- Chạy thử [Depth Anything V2 Small ONNX](https://huggingface.co/onnx-community/depth-anything-v2-small/tree/main/onnx) qua [ort](https://docs.rs/ort/latest/ort/) và ONNX Runtime CPU. Ghi lại phiên bản mô hình, mã kiểm tra, thông số tiền xử lý và phiên bản thư viện tương thích.
- Chuẩn hóa ảnh theo cấu hình mô hình. Ghi phép biến đổi kích thước và phần đệm để đưa kết quả về đúng tọa độ ảnh gốc sau xoay. Thử ảnh dọc, ngang, ảnh có viền và cặp vùng đảo thứ tự.
- Hoàn thiện ba công cụ bên dưới. Dùng trung vị và độ phân tán của các điểm hợp lệ. Thử vùng trộn nền, hai bề mặt gần bằng nhau, vùng quá nhỏ và yêu cầu trùng lặp. Đổi A và B phải đảo kết luận hoặc vẫn trả `unknown`.
- Chỉ điều chỉnh ngưỡng trên 10 ảnh phát triển. Đóng băng cấu hình trước khi chấm 20 ảnh giữ lại. Nếu dùng nhãn kiểm tra để sửa, cần tập độc lập mới cho lần xác nhận tiếp theo.
- Đo lần khởi động đầu, lần gọi lại, RAM cao nhất, tỷ lệ thành công và khả năng chạy ngoại tuyến. Kiểm tra khi thiếu hoặc hỏng trọng số và khi hủy yêu cầu. Chỉ tải mô hình khi có yêu cầu phân tích.
- **Bàn giao** — Ba công cụ hoạt động độc lập, mẫu kết quả JSON, ảnh độ sâu thu nhỏ và `reports/depth.md` so sánh với hai ngưỡng 85% và 80%. Nếu chưa đạt, báo cáo lỗi trước khi dùng kết quả để tự động hướng dẫn CAD.

**Kiểm chứng ngày 28/12/2026** — Tại SpaceSift, `cargo fmt --check`, `cargo clippy --offline --locked --all-targets -- -D warnings`, `cargo test --locked --offline`, `cargo build --release --locked --offline` và `cargo test --release --locked --offline` đều đạt. Đã chạy `cargo run --release --locked --offline --example evaluate -- dev`, chốt ngưỡng 0,045 và kiểm tra mã băm bản chạy trước khi chấm `test`. Trên 20 ảnh kiểm tra, trung vị khởi động 22,90 ms, phân tích lần đầu 2,235 giây, gọi lại 0,482 ms, bộ nhớ đỉnh cao nhất 360,18 MiB. `target\release\examples\evaluate.exe smoke` chạy trong CodexSandboxOffline. Có JSON và ảnh mẫu trong `reports/`. Đánh giá này dùng hộp có sẵn với nhãn quan sát, chưa đánh giá AI tự chọn vùng hoặc dựng MSCAD.

### 4. Cho AI gọi SpaceSift trong MutiS

- Trong AI_Hub, đăng ký MCP tên `spacesift` với đường dẫn tới bản Rust cục bộ. Bước này dùng bản đã biên dịch, chưa cần cơ chế tải bản phát hành.
- Sau khi MutiS xác thực tệp, truyền quyền theo đúng ảnh và phiên. Tách ảnh người dùng khỏi ảnh MSCAD tạo ra. Thử ảnh trong lượt hiện tại, ảnh ở lượt trước, đổi ảnh, vẽ mới, sửa bản cũ và mở hai cuộc trò chuyện.
- Mô tả cho AI khi nào cần phân tích toàn ảnh, xem vùng hay so sánh hai vùng. Tránh gọi khi chỉ hỏi bằng chữ và không có ảnh tham chiếu. Mỗi ảnh chỉ cần suy luận một lần trong phiên nếu mô hình và thiết lập không đổi.
- Nếu tắt tiện ích, hết giờ hoặc thiếu mô hình, giữ luồng gửi ảnh gốc và cho AI biết dữ liệu nào chưa có. Nếu người dùng hủy thì dừng tác vụ. Không tự bật lại hay gửi ảnh sang dịch vụ suy luận khác.
- **Bàn giao** — Bản tích hợp cục bộ, kiểm thử quyền và nhật ký đã loại dữ liệu riêng tư từ ít nhất một nguồn API và một CLI hỗ trợ MCP. Mỗi nguồn phải có lượt gọi thật và một ca dự phòng.

**Kiểm chứng ngày 28/12/2026** — Trong AI_Hub, đặt `$env:SPACESIFT_HOME='C:\GitHub\SpaceSift'` trước khi khởi động bản Rust mới để đăng ký `target\release\spacesift.exe serve --model <thư mục SpaceSift>\models\model.onnx`. Cấu hình đã lưu được ưu tiên, kể cả khi đã tắt. Chỉ thử trên cấu hình tạm, chưa thay đổi cấu hình MutiS cá nhân.

- `src/api/chat/handler/spacesift.rs` nhận tệp sau khi xác thực theo chat. Tối đa bốn ảnh duy nhất mỗi lượt. Khi sửa bản vẽ, CLI có thể tham chiếu ID ảnh cũ thuộc lịch sử đã xác thực. Bỏ ảnh cuối của lượt xem lại bốn góc theo dấu hiệu từ `cadReviewFeedback`. Antigravity dùng chung tệp cấu hình giữa các chat nên chỉ đi theo luồng ảnh gốc.
- `cargo build --locked` đạt. `cargo test --locked --quiet` ban đầu gặp 48 lỗi trong sandbox có hạn chế quyền truy cập tệp tạm. Chạy lại cùng lệnh với quyền bình thường đạt 618 bài, 0 lỗi, 12 bài được đánh dấu bỏ qua. Trong đó bài tích hợp SpaceSift được chạy riêng bên dưới. `git diff --check` và `rustfmt --edition 2021 --check src/api/chat/handler/spacesift.rs` đạt.
- `cargo test --locked spacesift` đạt 3/3 bài tự động. Hai lượt gọi cùng ảnh trong một tiến trình MCP trả cùng `analysis_id`. Phiên MCP mới từ chối ID cũ và phải phân tích lại. Đã thử hủy sau 20 ms và ép thời hạn 10 ms trên đường gọi MCP.
- `npm.cmd --prefix web run typecheck -- --incremental false` và `npm.cmd --prefix web run build` đạt. `node --test --test-concurrency=1 web/scripts/test-ai-cad.mjs web/scripts/test-cad-program.mjs web/scripts/test-mscad.mjs` đạt 36/36 với `MUTIS_CAD_TEST_URL=http://127.0.0.1:7878` và `MSCAD_LOCAL=1`.

**Chạy lại bài tích hợp** trong cửa sổ PowerShell riêng tại AI_Hub. Bài thử tạo hồ sơ mới dưới `target`, dùng ảnh CC0 14919 và phản hồi theo kịch bản qua HTTP trên 127.0.0.1. Không dùng khóa cá nhân.

```powershell
$env:SPACESIFT_HOME='C:\GitHub\SpaceSift'
$env:AI_HUB_CONFIG_PATH=Join-Path (Get-Location) ("target\spacesift-"+[guid]::NewGuid()+"\config.json")
cargo test --locked spacesift_local_providers -- --ignored --nocapture
```

**Nhật ký rút gọn** — Đạt 1/1. Cả hai nguồn đều ghi `MCP spacesift › analyze_image` và nhận `relative_inverse` khi có mô hình. Khi thiếu tệp ONNX, cả hai vẫn gửi ảnh gốc và nhận câu trả lời. Chưa đo khả năng AI tự chọn vùng hoặc chất lượng dựng hình.

```text
MCP read-only tools=3 cached=true crop=1 closer=b stale_id=rejected cancel=ok timeout=ok
openai_compat fallback=false requests=2 original=true depth=true tool_log=true answer=true
openai_compat fallback=true  requests=1 original=true depth=false tool_log=false answer=true
codex_cli     fallback=false requests=2 original=true depth=true tool_log=true answer=true
codex_cli     fallback=true  requests=1 original=true depth=false tool_log=false answer=true
```

### 5. Kiểm chứng hiệu quả với MSCAD

- Dùng một ca ghế làm mẫu xuyên suốt. AI xem ảnh, xác định vùng chân trước và sau, kiểm tra thứ tự, xem vùng tựa lưng, chọn kích thước có căn cứ hoặc ghi rõ giả định, rồi sinh lệnh MSCAD. Không tự quy đổi giá trị gần–xa thành chiều dài chân ghế.
- Sau khi dựng, kiểm tra hình học và bốn hình chiếu hiện có. AI đối chiếu với ảnh người dùng, sửa trong giới hạn lượt hiện hành. Thử lưu, mở lại, thay đổi một thông số rồi dựng lại.
- Chạy đối chứng A/B theo quy tắc bên dưới. Nếu phiên bản AI hoặc MSCAD khác lúc đo gốc, chạy lại cả hai nhánh trong cùng điều kiện. Khi chấm, ẩn tên nhánh để giảm thiên lệch.
- **Bàn giao** — `reports/mscad-ab.md`, bảng kết quả từng vật thể, bản dựng mẫu có thể chỉnh sửa, lỗi còn lại và kết luận đủ điều kiện hay cần sửa. Hoàn tất phép thử không đồng nghĩa với đủ điều kiện phát hành.

**Kiểm chứng ngày 28/12/2026** — Trong AI_Hub, chỉ bản lời nhắc CAD gửi cho nguồn có quyền SpaceSift mới cho phép ba công cụ phân tích ảnh. Giữ nguyên nội dung yêu cầu, dữ liệu dự án và lệnh định tuyến. Ảnh dựng bốn góc chỉ để đối chiếu. Bài tích hợp sử dụng phản hồi AI theo kịch bản, có chạy công cụ thật.

- Với ảnh phát triển 14919, gọi cả ba công cụ SpaceSift trước khi tạo lệnh. Chân trước gần hơn chân sau, vùng tựa có nhiều lớp sâu. Bốn góc được kết xuất bằng CPU từ lưới OCCT theo hướng của MSCAD. Một lần sửa khe sau mặt ghế đưa mô hình từ 17 lên 18 chi tiết. Dựng và kiểm tra khối bao giả định 500 × 452 × 940 mm. Mở lại, đổi T từ 28 lên 34 mm, lưu, mở lại và hoàn tác thành công. Tệp ở `C:\GitHub\SpaceSift\reports\chair-dev\`. Không dùng ca này để chấm A/B.
- `cargo run --release --locked --offline --example mscad_ab` tại SpaceSift đã xác minh 20 ảnh và tổng hợp `reports/mscad-ab/results.md`. Hiện có 10 bản dựng, 1 cặp đủ hai bản và 0 cặp chấm ẩn danh. Chưa đủ dữ liệu kết luận hiệu quả chung.
- Rust 1.94.1 tại SpaceSift đạt `cargo build --release --locked --offline`, `cargo test --locked --offline --all-targets --quiet` (13/13), `cargo fmt --check` và `cargo clippy --locked --offline --example mscad_ab -- -D warnings`. AI_Hub đạt `cargo build --locked`, `cargo test --locked --quiet` (619 đạt, 12 bỏ qua, 0 lỗi) và `cargo test --locked spacesift_local_providers -- --ignored --nocapture` (1/1 theo môi trường mục 4).
- Node 24.15.0, đặt `SPACESIFT_HOME=C:\GitHub\SpaceSift`, `MUTIS_CAD_TEST_URL=http://127.0.0.1:7878`, `MSCAD_LOCAL=1`. Lệnh `node --test --test-concurrency=1 web/scripts/test-ai-cad.mjs web/scripts/test-cad-program.mjs web/scripts/test-mscad.mjs web/scripts/test-spacesift-chair.mjs` đạt 38/38, không bỏ qua.

### 6. Bổ sung phân tích hình học theo lỗi thực tế

- Xếp lỗi theo số ca và mức ảnh hưởng. Nếu AI chọn sai bộ phận, thử tách vùng. Nếu sai độ nghiêng, thử khớp trục trên ảnh và phân biệt góc chiếu 2D với góc 3D. Nếu thiếu thông tin về bề mặt, thử mô hình có thông số camera và điểm 3D.
- Với góc nhìn mới, giới hạn thao tác trên phần có dữ liệu, đánh dấu vùng trống và gắn nhãn phần sinh thêm. Chỉ cung cấp chức năng ước lượng kích thước khi có căn cứ về tỷ lệ và nêu được độ bất định.
- Mỗi lần thử một thay đổi, đối chiếu cùng phiên bản cơ sở trên ảnh mới. Chỉ giữ khi giảm lỗi mục tiêu, không tăng số ca dựng thất bại và chi phí tài nguyên phù hợp máy thử. Nếu không cần mở rộng, ghi lý do và số liệu.
- **Bàn giao** — `reports/geometry.md` nêu lỗi, cách thử, kết quả, RAM, thời gian và quyết định giữ hoặc bỏ. Nếu thay đổi bản phát hành, chạy lại phép thử giai đoạn 5 trên dữ liệu chưa dùng để chỉnh.

### 7. Đóng gói và phân phối như DocSift

| Bước | Tên | Điều kiện hoàn tất | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 7d | Tách nguồn | Xác minh mã, kiểm thử và rà soát quyền phân phối | done | 5977b34 khớp 316bd05 ngoài reports, loại 473 tệp mới khỏi tag. 14/14 test đạt. Đã rà soát Cargo, DirectML 1.15.4, ONNX Runtime 1.24.2 và thêm thông báo vào ZIP. Không kèm trọng số hay cấp giấy phép mới cho mã dự án. |
| 7e | Phát hành | Tag riêng, GitHub Release công khai, kiểm tra tải xuống | done | [v0.2.0](https://github.com/HCodi24/SpaceSift/releases/tag/v0.2.0) công khai 29/12/2026. Tải ẩn danh ZIP và SHA-256 đều khớp. ZIP công khai 17.741.812 byte, SHA-256 8f1f459c73e91f444f96a0a07bcbc9f1058348dd1d7244d540ce3167b493f143. Gói nội bộ cũ có mã khác. |

| Bước | Tên | Điều kiện hoàn tất | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 7a | Gói nội bộ | EXE, DLL độc lập, phiên bản, SHA-256 và thông tin giấy phép | partial | ZIP 0.2.0 đã kiểm tra CRC, SHA-256 và MCP trên ảnh 14919. Có danh mục 120 mục Cargo, thiếu xác nhận quyền phân phối. |
| 7b | Tiện ích | Cài, kiểm tra trọng số, bật tắt, cập nhật, quay lui và gỡ an toàn | partial | spacesift_package_api đạt với trọng số cục bộ và hai bản sao 0.2.0. Chưa thử tải mạng, phiên bản khác thật và giao diện desktop. |
| 7c | Xác minh | Thử lỗi, chạy ngoại tuyến, hồi quy và Windows sạch | partial | Từ chối sai phiên bản và trọng số hỏng, giữ cấu hình. 23 bài Rust và 9 ca web đạt, typecheck đạt. Chưa thử Windows sạch ngắt mạng và dựng MSCAD từ bộ cài. |

- Chỉ chọn bản đáp ứng tiêu chí chất lượng bên dưới. Kiểm tra quyền phân phối từng thư viện và trọng số. Đóng gói `spacesift.exe`, thư viện ONNX Runtime phù hợp nếu liên kết động, thông báo giấy phép, số phiên bản và mã kiểm tra. Tách tải trọng số khỏi kiểm tra phiên bản.
- Trong AI_Hub, hỗ trợ cài, bật, tắt, xem phiên bản, cập nhật, quay lui và gỡ gói. Thử khi tải dở, sai mã kiểm tra hoặc phiên bản không tương thích. Giữ bản đang chạy tốt nếu cập nhật lỗi.
- Trên máy Windows sạch không cài môi trường phát triển, chạy đủ luồng cài đặt, phân tích một ảnh, gọi từ MutiS và dựng MSCAD. Ngắt mạng sau khi cài để kiểm tra riêng SpaceSift. Nhà cung cấp AI từ xa vẫn có thể cần mạng.
- **Bàn giao** — Gói ứng viên phát hành, hướng dẫn sử dụng độc lập và với MutiS, bảng tương thích, biên bản kiểm thử máy sạch và cách khôi phục. Việc công bố gói ra bên ngoài là quyết định riêng của chủ dự án.

## Kiểm tra kỹ thuật khi bắt đầu viết mã

- Tại SpaceSift, dự kiến đưa `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test --locked` và `cargo build --release --locked` vào CI. Bổ sung bài chạy với ảnh RGB cùng trọng số thật, ghi riêng kết quả khi thiếu tài nguyên. Kiểm thử giả lập không thay thế phép đo mô hình thật.
- Tại AI_Hub, chạy build và kiểm thử theo CI ứng với phần thay đổi. Bao gồm kiểm thử Rust cho MCP, tệp đính kèm và đăng ký tiện ích. Khi sửa luồng CAD trên web, kiểm tra kiểu, build và chạy các bộ `web/scripts/test-ai-cad.mjs`, `test-cad-program.mjs` và `test-mscad.mjs`. Ghi rõ ca bị bỏ qua vì thiếu dịch vụ.

## Giao diện công cụ cho bản thử nghiệm

1. `analyze_image(image_id)` nhận mã ảnh được cấp quyền, trả kích thước sau xoay, mã phân tích trong phiên, loại độ sâu, phiên bản mô hình và cảnh báo. Ảnh độ sâu thu nhỏ chỉ gửi khi cần.
2. `inspect_region(analysis_id, box)` trả ảnh cắt và thống kê độ sâu vùng. Vùng dùng bốn số trái, trên, phải, dưới trong khoảng 0–1, gốc trên trái sau khi xử lý EXIF. Phản hồi nêu rõ vùng lẫn nền hoặc thiếu điểm hợp lệ.
3. `compare_regions(analysis_id, a, b)` trả vùng gần camera hơn hoặc `unknown`, nguyên nhân và thông tin độ phân tán. Dùng thống kê bền vững theo vùng, kiểm tra trường hợp hai vùng chồng lấn, gần bằng nhau và vùng mảnh. AI nhận câu mô tả ngắn kèm JSON.

Trong MutiS, ánh xạ mã ảnh sang đúng tệp đã xác thực theo phiên. Khi chạy độc lập, bên gọi cung cấp danh sách tệp cho phép. Không nhận URL tùy ý. Giới hạn dung lượng tệp, số pixel giải nén, thời gian chạy và bộ nhớ đệm. Xóa dữ liệu theo phiên, không ghi ảnh vào log. Không gửi ảnh tới dịch vụ suy luận bên ngoài. Việc gửi ảnh gốc cho nhà cung cấp AI vẫn theo cài đặt chat của MutiS.

## Ranh giới của bằng chứng hình học

- Phân biệt thông tin **nhìn thấy trên ảnh**, **ước lượng từ mô hình**, **được người dùng cung cấp hoặc hiệu chuẩn** và **giả thuyết phần khuất**. Khi mâu thuẫn, ưu tiên số đo đã xác nhận và báo rõ chỗ khác biệt.
- Ứng viên chạy thử là [Depth Anything V2 Small ONNX](https://huggingface.co/onnx-community/depth-anything-v2-small). Thử bản lượng tử hóa trên CPU, đối chiếu với bản chính xác hơn nếu mất chi tiết. Chốt môi trường chạy sau khi đo trên Windows. Không chuyển điểm độ sâu tương đối thành mm hoặc góc 3D.
- Với yêu cầu góc nhìn mới, thử [MoGe](https://github.com/microsoft/MoGe) hoặc mô hình phù hợp giấy phép có thông tin camera và điểm 3D. Đánh dấu lỗ ở vùng chưa quan sát, tách riêng phần do mô hình sinh. Một số đo thật có thể hỗ trợ hiệu chỉnh tỷ lệ khi xác định đúng hai đầu mút. Các phần còn lại vẫn có sai số.
- Chưa đưa tái tạo mặt sau 360°, huấn luyện lại AI hoặc đo dung sai sản xuất vào bản thử nghiệm.

## Cách đo hiệu quả và quyết định phát hành

1. Dùng cùng ảnh, câu yêu cầu, phiên bản AI, cài đặt, số đo được cung cấp và số lượt sửa cho hai nhánh. Nhánh A chạy MSCAD như hiện tại. Nhánh B thêm SpaceSift. Mỗi lần chỉ đưa cho AI một ảnh RGB. Các ảnh phụ và số đo dùng chấm điểm được giữ riêng. Không dùng ảnh kiểm tra để chỉnh ngưỡng.
2. Trên tập kiểm tra, đặt mục tiêu ít nhất 100 cặp vùng đã xác định thứ tự, thêm các cặp không đủ thông tin để kiểm tra khả năng từ chối. Với cặp có nhãn rõ, mục tiêu đúng ít nhất 85% trong số đã trả lời và trả lời ít nhất 80% tổng số. Báo riêng số lần khẳng định sai trên cặp mơ hồ.
3. Chỉ số chính cho CAD là số ảnh dựng thành công với đủ bộ phận chính nhìn thấy và đúng quan hệ trước–sau theo danh sách kiểm tra lập trước. Mục tiêu đề xuất là nhánh B đạt thêm ít nhất 3 trên 20 ảnh so với A, không tăng số bản dựng lỗi. Báo riêng số trường hợp tốt lên, xấu đi, sai tỷ lệ, tự bịa phần khuất, thời gian và số lượt gọi. Không tính mô hình không dựng được là một ca thành công.
4. Nếu chưa đạt, xác định lỗi nằm ở nhận diện vùng, ước lượng chiều sâu, cách AI đọc kết quả hay lệnh CAD. Sửa đúng khâu và thử lại trên ảnh chưa dùng để tinh chỉnh trước khi phát hành. Bộ 20 ảnh chỉ đủ để quyết định thử nghiệm tiếp, chưa đủ để khẳng định độ chính xác phổ quát.

## Vị trí tích hợp đã đối chiếu

- `src/features/extensions/docsift.rs` và `src/core/config/mcp/mod.rs` có cơ chế thăm dò phiên bản và cấu hình MCP. Tách bước kiểm tra phiên bản khỏi tải mô hình.
- `src/api/chat/handler/resolve.rs` xác thực tệp đính kèm và cấp quyền theo tệp cho DocSift. Áp dụng nguyên tắc tương tự cho ảnh được chọn. Không cấp quyền cả thư mục chat.
- `web/src/components/features/chat/use-chat.ts` và `web/src/lib/cad/ai-cad.ts` chọn ảnh gốc, khôi phục ảnh từ lượt trước và soạn yêu cầu CAD. Giữ ảnh đúng khi sửa bản vẽ cũ hoặc bắt đầu bản mới.
- `web/src/components/features/cad-editor/ai-cad-pane.tsx` đã gọi `verifyGeometry` và `reviewShot`. Giữ giới hạn lượt sửa hiện có. Ảnh dựng bốn góc là bằng chứng về bản dựng, không phải góc chụp thật bổ sung của vật gốc.

Sau mỗi giai đoạn, cập nhật đúng dòng bằng lệnh đã chạy, kết quả, đường dẫn báo cáo hoặc commit. Dùng `partial` khi còn tiêu chí chưa kiểm chứng. Chỉ dùng `done` khi kiểm tra đủ các tiêu chí của dòng đó.
