# Kế hoạch nâng cấp STEP trong MutiS

Mục tiêu là mở cụm lớn mà vẫn thao tác được, tìm đúng chi tiết và xuất một file có cây lắp ráp kiểm chứng được. Giữ xử lý cục bộ, không gọi dịch vụ ngoài hoặc yêu cầu cài SOMA, SolidCraft. Giữ khung 3D tràn viền và bảng Chi tiết nổi bên trái.

Đây là kế hoạch đề xuất. Các ngưỡng dưới đây là mục tiêu nghiệm thu, chưa phải kết quả đo. Mỗi giai đoạn có thể phát hành riêng khi qua kiểm thử.

## Bộ kiểm thử chung

- Dùng cube_100mm.step và dining_chair.step để thử nhanh. Bổ sung cụm 219 chi tiết trong ảnh khi có đúng bộ nguồn. Ghi riêng số file, số lần xuất hiện của chi tiết và số lưới. Không suy số file từ ảnh.
- Bổ sung mẫu có hai bản sao cùng hình học đặt khác vị trí, cụm lồng nhau, tên tiếng Việt, mặt trụ, đơn vị khác nhau, file hỏng và hai chuẩn STEP khác nhau.
- Đo trên cùng máy, bản build và kích thước cửa sổ. Chạy 5 lần mở mới và 5 lần tải lại, ghi trung vị và lần chậm nhất. Ghi thời gian tới hình đầu tiên, tới khi thao tác được với cả cụm, RAM đỉnh, số khung vẽ khi đứng yên và độ trễ khi xoay.
- Mỗi đợt chạy typecheck, lint, kiểm thử chức năng liên quan và thử trong ứng dụng desktop. Kiểm tra cả file đơn, kéo thả, chuyển tab, đóng bảng, tải lại và gửi phép đo vào chat.

## 1. Tốc độ mở, phản hồi và bộ nhớ

**Trạng thái** — Đã triển khai trong mã nguồn, còn nghiệm thu trên desktop với bộ 219 chi tiết. Giữ các ô kiểm bên dưới cho đến khi xác nhận trên máy thật.

| Phép thử trên Node với cube_100mm.step và dining_chair.step | Trung vị 5 lượt |
|---|---:|
| Trước thay đổi, riêng bước OCCT phân tích 2 file | 580 ms |
| Trước thay đổi, riêng bước tạo cạnh | 9,7 ms |
| Worker mới, từ lúc bắt đầu đọc đến lưới đầu tiên | 515 ms |
| Worker mới, đọc và phân tích cả 2 file | 1.343 ms |
| Tải lại cả 2 file, so sánh byte và tái sử dụng lưới | 2,9 ms |

Phép đo mở mới gồm cả khởi tạo Worker và WASM, khác phạm vi với phép đo OCCT ban đầu. Chưa tính HTTP, WebGL và thời gian tới khung hình thực tế. Không suy ra mức tăng tốc trên desktop từ bảng này.

Chạy lại kiểm tra dữ liệu bằng `node web/scripts/test-cad-worker.cjs C:/CAD/cube_100mm.step C:/CAD/dining_chair.step`. Kịch bản dùng luồng Node với OCCT cài trong web, kiểm tra 16 lưới, dữ liệu mặt, chuyển quyền sở hữu bộ đệm, xuất gộp, đổi dữ liệu, file hỏng và hủy. Khi nghiệm thu desktop cần kiểm tra thêm việc tải /app/occt-worker.js và WASM từ bản đóng gói.

Điểm sửa chính là model-pane.tsx, load-model.ts và model-viewer.ts.

- [ ] Đo bản hiện tại trước khi sửa. Ghi tách thời gian đọc ổ đĩa, phân tích STEP, tạo cạnh và vẽ.
- [ ] Chuyển sang vẽ khi cần. Vẽ lại khi camera thay đổi, còn quán tính, đổi kích thước, thêm hình, chọn mặt, đo hoặc đổi trạng thái ẩn hiện. Chỉ tạo cạnh khi cần.
- [ ] Tách OCCT WebAssembly vào một Web Worker trước. Đọc đón tối đa hai file, giới hạn tổng byte đang chờ. Chỉ tăng worker khi số đo cho thấy có lợi và RAM cho phép.
- [ ] Hiện dần theo lô, giữ nguyên góc nhìn sau khi người dùng bắt đầu xoay. Dùng Spinner của app kèm số file đã xử lý, tổng file, số lỗi và nút Hủy. Không tự động bỏ qua lỗi khi xuất.
- [ ] Khi hủy hoặc đổi tab, dừng đọc, chấm dứt tác vụ đang phân tích, bỏ kết quả cũ và giải phóng GPU. Bảo toàn dữ liệu gốc dùng để xuất khi chuyển bộ đệm giữa các luồng.
- [ ] Sau khi đo RAM, cân nhắc cache giới hạn theo dung lượng. Nếu đọc lại nguồn khi xuất, kiểm tra phiên bản file và yêu cầu tải lại khi dữ liệu đã đổi.

**Nghiệm thu** — Sau khi camera dừng, không phát sinh lần vẽ mới trong 10 giây đứng yên. Hủy phản hồi trong 1 giây, không có chi tiết cũ xuất hiện sau đó. Sau 5 vòng mở và đóng, số tài nguyên GPU do viewer giữ không tăng dần. So sánh hiệu năng trước và sau trên bộ 219 chi tiết, không đánh đổi tính đúng của file xuất.

## 2. Tìm, chọn và cô lập chi tiết

- [x] Gắn mã theo file, đường dẫn trong cây và vị trí trong nút OCCT. Khi nguồn thiếu cây, dùng thứ tự thân trong file. Mã có thể đổi nếu cấu trúc nguồn thay đổi.
- [x] Thêm tìm kiếm theo tên file hoặc chi tiết, ẩn/hiện cả nhóm, hiện tất cả và cô lập lựa chọn. Thoát cô lập trả về trạng thái ẩn trước đó.
- [x] Chọn trên mô hình để mở nhóm và cuộn tới thẻ. Chọn thẻ để tô sáng đúng hình và đưa vào vừa khung khi được yêu cầu. Giữ riêng thao tác chọn mặt để đo.
- [ ] Kiểm tra bảng nổi ở chiều rộng 320, 620 và 1000 px. Chỉ tối ưu số thẻ dựng cùng lúc nếu đo thấy cuộn chậm.

Kiểm tra bằng mã đã đạt trên hai file mẫu với 16 lưới và các ca tên trùng, đổi thứ tự, tìm không dấu, ẩn và khôi phục. Mô phỏng camera và tính chiều rộng CSS đã đạt tại 320, 620 và 1000 px. Còn kiểm tra trực quan thao tác cuộn, chọn hai chiều và đo khi mở cụm 219 chi tiết trên desktop.

**Nghiệm thu** — Hai chi tiết trùng tên vẫn chọn đúng hai chiều sau tải lại. Chi tiết ẩn không nhận nhấp hoặc phép đo. Lọc danh sách không tự ẩn hình. Mở bảng không làm đổi camera hay thu nhỏ vùng vẽ.

## 3. Cây Assembly và xuất STEP

**Đã triển khai trong MutiS.** Bản occt-import-js hiện có đọc được cây, lưới và màu, không có hàm ghi STEP. Worker xuất riêng đọc quan hệ sản phẩm và ghi các bản ghi STEP Part 21, giữ B-Rep nguồn. Chưa tích hợp thêm OCCT/XDE. Hộp thoại cho nhập tên cụm, gom file cùng tên nhóm, chọn phạm vi và chọn thư mục nếu môi trường hỗ trợ. Nếu không, dùng Tải xuống.

**Giới hạn** — Các nguồn phải cùng FILE_SCHEMA. Xuất một phần chỉ áp dụng khi xác định được liên kết sản phẩm hoặc tập thân B-Rep tương ứng. Từ chối cấu trúc không ánh xạ được, chẳng hạn cụm con dùng chung cần tách thành nhiều bản khác nhau. Trước khi lưu, đọc lại bằng OCCT và so khớp số lượng, tên, tọa độ đỉnh, chỉ số tam giác, số mặt và màu lưới. Đây chưa phải phép kiểm tra chính xác toàn bộ B-Rep.

**Đã thử** — Hai file AP214 mẫu trên Node, 16 lưới toàn cụm, 8/15 lưới từ ghế, hai bản sao cùng nguồn và xuất lại một phần từ cây lồng. Đã kiểm tra tên tiếng Việt, các mã tham chiếu, số quan hệ lắp ráp, file lỗi, khác chuẩn và ẩn hết. Còn kiểm tra chéo bằng trình đọc CAD độc lập, hộp thoại lưu/hủy trên desktop, nguồn khác đơn vị và bộ 219 chi tiết.

- [ ] Thử trên mẫu nhỏ trước khi thay merge-step.ts. Xác minh thư viện hiện có cung cấp được cây, phép biến đổi, tên, màu và liên kết tới hình học gốc đến đâu. Nếu thiếu, thử mô-đun OCCT/XDE đóng gói cục bộ trong WebAssembly và đánh giá dung lượng, giấy phép, RAM.
- [x] Đọc cây gốc, giữ cấu trúc lồng và các lần đặt chi tiết. Với thư mục rời, tạo một cụm cha và một nhóm theo file. Cho phép đặt tên và nhóm lại. Không tự suy diễn vị trí lắp khi thiếu tọa độ.
- [x] Mặc định xuất toàn bộ. Cho chọn chỉ xuất phần đang hiện khi đã ánh xạ được chi tiết tới hình học gốc. Không lọc bằng cách xóa dòng STEP hoặc xuất lưới tam giác thay cho vật thể gốc.
- [ ] Cho đặt tên và chọn nơi lưu, tránh ghi đè. Báo rõ file lỗi, tham chiếu ngoài chưa giải quyết hoặc chuẩn không hỗ trợ. Giữ cách gộp hiện tại như lựa chọn riêng nếu chưa tạo được cây.

**Nghiệm thu** — Mở lại bằng MutiS và kiểm tra chéo bằng trình đọc độc lập trong thử nghiệm. Đối chiếu cụm cha, nhóm con, số lần xuất hiện, tên, màu, vị trí, hướng và kích thước từng chi tiết sau quy đổi đơn vị. Thử xuất toàn bộ, xuất phần hiện, ẩn hết, hủy lưu và lỗi đầu vào. Không báo thành công nếu xuất thiếu.

## 4. Đo hình học, mặt cắt và tách cụm

- [x] Đo khoảng cách giữa hai mặt phẳng song song, đường kính trụ và diện tích trên các mặt STEP nhận diện được. Kết quả từ lưới có dấu ≈ trong Preview và chat.
- [x] Cắt để xem theo X/Y/Z, kéo vị trí, đảo hướng và hoàn nguyên. Không tạo mặt bịt hoặc sửa hình gốc.
- [x] Tách theo nhóm hoặc chi tiết, khóa đo khi độ tách lớn hơn 0. Hoàn nguyên và xuất theo vị trí lắp gốc.

**Phạm vi đo** — Worker đối chiếu thứ tự vỏ, mặt, đỉnh biên và phương trình mặt trong STEP đơn vị mm. Hỗ trợ diện tích mặt phẳng giới hạn bởi đoạn thẳng và đường tròn kín, diện tích thành trụ có hai đường tròn biên và đường kính trụ. Nếu không khớp tọa độ, cấu trúc không hỗ trợ hoặc từng file lớn hơn 24 MiB, dùng lưới và ghi gần đúng. Điểm bấm và kích thước hộp bao luôn từ lưới.

**Kiểm thử** — Chạy `node web/scripts/test-cad-tools.cjs C:/CAD/cube_100mm.step C:/CAD/test-plate/CAD_pipeline_test.step`. Khối 100 mm cho 10.000 mm² mỗi mặt. Tấm 100 × 60 × 5 mm có bốn lỗ Ø6 mm cho diện tích mặt 6.000 − 36π mm² và thành lỗ 30π mm² ở hai mật độ lưới. Sai số tính toán dưới 1e-8 theo đơn vị từng phép thử, không phải dung sai cam kết cho file khác. Mô phỏng Three.js đã thử cắt, chọn, tách, đặt lại và xuất. Còn nghiệm thu hiển thị GPU trên desktop và bộ 219 chi tiết.

**Nghiệm thu** — Dùng mẫu có kích thước đã biết, ghi sai số theo đơn vị và dung sai nguồn. Tăng mật độ lưới không làm thay đổi kết quả đo B-Rep ngoài dung sai. Đặt lại phải khôi phục vị trí ban đầu. Xuất khi đang cắt hoặc tách vẫn giữ nguyên hình học và vị trí lắp.

## Giai đoạn 5 — Cây cụm lắp, màu mặt và STEP liên kết

Preview hiển thị các nhánh lồng nhau, số chi tiết và nút ẩn/hiện cả nhánh. Khi tên sản phẩm và số chi tiết khớp với lưới OCCT, worker phục hồi các cấp từ NEXT_ASSEMBLY_USAGE_OCCURRENCE. Nếu không đối chiếu được, giữ cây OCCT. Các lần lắp cùng một cụm có định danh riêng. Màu mặt do OCCT cung cấp được ưu tiên khi vẽ, sau đó mới dùng màu chi tiết. Khi đọc lại bản xuất, kiểm tra thêm màu từng mặt.

Mở file tổng bằng đường dẫn trên đĩa hoặc mở thư mục. Worker ghép tham chiếu AP214 dùng DOCUMENT_FILE và APPLIED_DOCUMENT_REFERENCE trong bộ nhớ, giữ vị trí lắp và bỏ các bản rời trùng khi mở thư mục. Chỉ đọc tên STEP cùng thư mục, cùng schema, giới hạn 24 cấp, 512 file liên kết và 200 MiB mỗi cụm. Kéo thả một file tổng không cấp quyền đọc các file bên cạnh.

Đã thử bộ CAX-IF s1-c5-214 với 12 file liên kết, 11 chi tiết và hai lần lắp FOOT. Kiểm tra xuất rồi đọc lại, thiếu file, đường dẫn vượt thư mục và mở thư mục khi file tổng đứng cuối. Kiểm tra màu mặt bằng dữ liệu màu giả lập trong test-cad-tools.cjs. Còn nghiệm thu trực quan trên desktop với bộ 219 chi tiết.

## Giai đoạn 6 — Đọc song song

Mỗi thư mục dùng tối đa một nửa số luồng CPU được báo, từ 1 đến 4 worker OCCT. Máy báo RAM tối đa 2 GB dùng 1 worker, tối đa 4 GB hoặc không có thông tin RAM dùng tối đa 2 worker. Mỗi worker xử lý lần lượt từng file. Trả kết quả theo thứ tự thư mục để giữ chỉ số chi tiết, giới hạn số kết quả chờ và dừng cả nhóm khi hủy.

## Giai đoạn 7 — Lưu hình học trong IndexedDB

Sau bộ đệm RAM, kiểm tra SHA-256 của nội dung STEP và phiên bản bộ đọc. Mỗi lần mở vẫn đọc file gốc để kiểm tra thay đổi và phục vụ xuất. IndexedDB chỉ giữ hình học cùng thông tin cây, trong phạm vi dữ liệu ứng dụng của cùng origin. File tổng có tham chiếu ngoài luôn được xử lý lại. Nếu thiếu Web Crypto hoặc IndexedDB, tiếp tục đọc bằng OCCT. Tăng VERSION trong step-cache.ts khi thay đổi OCCT, thông số dựng lưới hoặc cấu trúc dữ liệu.

Giữ tối đa 512 mục, tổng ước tính 256 MiB, mỗi mục tối đa 32 MiB. Xóa mục cũ nhất theo thời điểm ghi. Xóa dữ liệu trang sẽ xóa bộ đệm.

Chạy test-cad-worker.cjs với cube_100mm.step và dining_chair.step để so sánh 1 và 2 worker trên 16 bản của mẫu ghế có phần trắng cuối file khác nhau. Test dùng worker thật và mô phỏng lưu trữ bằng structuredClone. Cần đo thêm IndexedDB, dựng GPU và bộ 209 file trên Desktop.

## Giai đoạn 8 — Hiển thị bề mặt trước

Trong lúc nạp và khi kéo mô hình, giới hạn mật độ điểm ảnh ở 1. Các bề mặt vẫn dùng lưới đầy đủ để giữ kết quả chọn, đo và xuất. Khi đọc xong và ngừng kéo, khôi phục mật độ tối đa 2 và tạo đường cạnh theo từng đợt khoảng 5 ms mỗi khung. Một chi tiết phức tạp có thể vượt thời gian này vì Three.js dựng toàn bộ cạnh của một lưới trong một lần. Tab ẩn dừng vẽ.

Test CAD dùng Three.js với renderer mô phỏng, 100 bản sao của tấm bốn lỗ. Chỉ so thời gian CPU trước và sau khi tạo cạnh, chưa đo GPU hay thời gian tải thư mục thực tế.

## Giai đoạn 9 — Bộ đọc native OCCT 8.0.2 trên Windows x64

Giải nén gói Windows x64 `occt-combined-release-no-pch.zip` của OCCT 8.0.2. Chạy `./scripts/setup-occt.ps1 -Combined <thư-mục-chứa-opencascade-và-3rdparty>` từ PowerShell. Script sao chép header, thư viện liên kết và DLL vào `.sdk/occt-8.0.2` trong dự án, không đổi PATH hệ thống. Git bỏ qua thư mục này. Cần MSVC C++17 và mã nguồn C++ trong `web/node_modules/occt-import-js`. Build frontend trước khi build backend để cập nhật tài nguyên nhúng.

Chạy `cargo test --features native-step native_step` và `cargo build --release --features native-step`. Test đọc cube.step và chuyển kết quả nhị phân sang bộ giải mã Preview để kiểm tra 6 mặt, 12 tam giác. Các lệnh build trong Dev và scripts/build-desktop.ps1 tự chọn native khi SDK cục bộ đã sẵn sàng. Cargo không có cờ tính năng vẫn dùng WASM. Nếu chỉ định CASROOT hoặc OCCT_INCLUDE_DIR và OCCT_LIB_DIR riêng, cần tự cung cấp các DLL phù hợp. Trước khi phát hành cần kiểm tra bộ cài trên máy sạch và giấy phép phân phối thư viện phụ thuộc.

Worker chỉ thử native trên localhost hoặc IP loopback khi backend MutiS báo hỗ trợ, tối đa 32 MiB đầu vào, một lần nhập native đồng thời. File kéo thả dùng WASM khi mở. Worker tự chuyển về WASM khi backend bận, hết thời gian hoặc dữ liệu trả về lỗi. Việc hủy worker không ngắt được lời gọi C++ đang chạy. Cơ chế xuất vẫn dùng STEP nguồn và đọc lại để đối chiếu. Cần nghiệm thu tương thích giữa hai bộ đọc trước khi bật mặc định.

## Thứ tự phát hành

Ưu tiên bản đo cơ sở và vẽ theo nhu cầu, sau đó mới đổi cơ chế nạp. Chốt định danh chi tiết trước khi đồng bộ thẻ. Thử khả năng đọc cây và ghi B-Rep ngay sau giai đoạn 1 để phát hiện giới hạn thư viện sớm. Không để phần thử nghiệm này chặn tính năng tìm kiếm ở giai đoạn 2. Chốt thời lượng giai đoạn 3 và 4 sau khi có kết quả thử.
