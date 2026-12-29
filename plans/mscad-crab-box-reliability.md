# MSCAD — Giữ thân hộp khi lỗi và cải thiện độ mượt

Mục tiêu là dựng đúng hộp nuôi cua, giúp người dùng nhìn thấy phần còn hợp lệ khi một bước lỗi và giữ thao tác 3D phản hồi trong lúc sửa. Đây là kế hoạch tiếp nối [phục hồi hình học](mscad-geometry-recovery.md). Giữ nguyên các chức năng đã có và kiểm tra lại với ca thực tế.

## Theo dõi triển khai

| Số | Giai đoạn | Điều kiện hoàn thành | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Tái hiện và đo ban đầu | Phát lại phiên gốc, đối chiếu lệnh AI trước và sau chuyển đổi, xác định điều kiện gây lỗi bước 8 và ghi số đo ban đầu. Nếu thiếu phiên gốc, tạo mẫu thay thế và giữ trạng thái partial. | partial | web/scripts/test-crab-box.mjs, OCCT cục bộ. Mẫu thay thế lỗi bước 8, 10/11 rồi 11/11 và 332 × 412 × 170. Lần đầu 175/421 ms (dựng/sửa). Chưa có quyền đọc phiên gốc trong AppData, chưa đo desktop. |
| 2 | Giữ đúng kết quả từng lượt | Chat, Activity, bản nháp, khung 3D và lịch sử mở lại cùng trỏ đến một lượt. Phân biệt bản thiếu chi tiết và bản đủ hình nhưng sai kích thước. | partial | reply-preview.test.cjs từng lưu 9 thay vì 8, nay giữ đúng 8 và token lượt mới. cad_session_api xác nhận số đo và ID sau mở lại, hoàn tác và làm lại. Chưa đối chiếu toàn bộ Activity với phiên desktop thật. |
| 3 | Ngăn và sửa lỗi tham chiếu | Kiểm tra trước khi dựng, báo nguyên nhân cụ thể, sửa được trường hợp xác định duy nhất và từ chối sửa mơ hồ. Đối chiếu hình học sau cắt, thử hoàn tác và bảo toàn dữ liệu gốc. | done | Mẫu 11 chi tiết chạy với OCCT, test-crab-box.mjs 3/3 đạt. Xác định NON_PARALLEL, đề xuất đổi end sang fixed có duyệt, kiểm tra thể tích 6 khe, hoàn tác, từ chối 5 ca không an toàn. Chưa suy rộng sang phiên gốc. |
| 4 | Giữ hình đến bước hợp lệ | Khi bước 8 lỗi, hiện thân đến bước 7 nếu hợp lệ, đánh dấu vùng lỗi và giữ phụ kiện độc lập. Bản tạm không được tính là hoàn chỉnh, không ghi đè hay xuất nhầm. | partial | OCCT giữ 10 khối hoàn chỉnh, xem riêng thân ở bước 7. Thể tích chênh đúng 16.000 mm³. reply-preview.test.cjs kiểm tra 10/11, 11/11 sai kích thước, chặn áp dụng, thumbnail và xuất. Giới hạn một thân tạm mỗi lượt. Chưa thử trực quan, chưa kiểm tra mọi trường hợp lỗi đầu/cuối chuỗi. |
| 5 | Kiểm tra kích thước và vòng sửa AI | Tách kích thước thân và toàn cụm, xác minh khe cắt, xử lý chênh lệch đúng phạm vi, giới hạn lượt sửa và dừng khi không tiến bộ. | done | test-crab-box.mjs, test-cad-program.mjs, reply-preview.test.cjs và Rust kiểm tra phạm vi theo ID hoặc số thứ tự, phụ kiện Gá 9 tạo biên X/Y, giới hạn 3 lần và dừng lặp. Thân 320 × 400 × 170, toàn cụm 332 × 412 × 170. Dữ liệu QA. |
| 6 | Tối ưu dựng và tương tác | Đạt các ngưỡng hiệu năng bên dưới, xác nhận phần không đổi được tái sử dụng và lượt cũ không cập nhật nhầm màn hình. | partial | MSCAD_BENCH=1, test-crab-box.mjs. Trung vị 10 lượt dựng không cache 481,88 ms và 10 lượt có cache 0,23 ms, riêng buildProject. Sửa thân chỉ gọi lại OCCT cho thân, tái dùng 10 phụ kiện. Chưa đo FPS, thao tác và GPU trên desktop. |
| 7 | Nghiệm thu trên desktop | Hồi quy qua FE, Rust và OCCT, kiểm tra bản cài thực tế, mở lại phiên, lưu và xuất lại mô hình hoàn chỉnh. Có số đo, ảnh đối chiếu và cách quay lại bản ổn định. | partial | Web 103/103 đạt, Rust Native 34 đạt và 2 bỏ qua. Build web và backend debug đạt. Mẫu QA mở lại .mscad, STEP có 11 khối và đúng 6 khe. Chưa triển khai, khởi động lại hay nghiệm thu trên desktop thật. |

## Nhật ký kiểm tra ngày 29/12/2026

- Node 24.15.0, máy chủ hình học cục bộ tại 127.0.0.1 cổng 7878. Chạy từ gốc kho bằng PowerShell. Mẫu tạo trong bộ nhớ, không đụng đến bản vẽ thật.

```powershell
$env:MSCAD_LOCAL='1'
$env:MUTIS_CAD_TEST_URL='http://127.0.0.1:7878'
node --test --test-concurrency=1 web/scripts/test-mscad.mjs web/scripts/test-sketch.mjs web/scripts/test-assembly.mjs web/scripts/test-cad-program.mjs web/scripts/test-ai-cad.mjs web/scripts/test-cad-trace.mjs web/scripts/test-geometry-cache.mjs web/scripts/test-crab-box.mjs web/scripts/reply-preview.test.cjs web/scripts/chat-activity.test.cjs web/scripts/preview-selection.test.cjs web/scripts/model-display-label.test.cjs
$env:MSCAD_BENCH='1'
node --test web/scripts/test-crab-box.mjs
```

- 103 đạt, 0 lỗi, 0 bỏ qua. Bài bổ sung kiểm tra lỗi ở bước đầu, bước cuối, bước trước cũng lỗi, phụ thuộc chờ và hủy. Không lấy hình tạm làm kết quả đo. Tô Sketch chỉ khi xác định được tọa độ trực tiếp, không suy diễn vị trí đối với chi tiết đã lắp. Chỉ khôi phục hình cũ khi có bản cùng ID trong bộ nhớ của phiên.
- Trong mẫu, yêu cầu đo riêng thân dùng `expect.part` là UUID hoặc thứ tự từ 1 trong danh sách cuối. Thiếu trường này vẫn đo phủ bì. Không kết luận 12 mm chênh lệch trong ảnh thật có cùng nguyên nhân. Trường hợp liên kết end phù hợp, chọn “Thử cắt trên mặt phẳng cố định”, xem bản nháp và kiểm tra trước khi áp dụng. Không suy đoán độ sâu của through.
- Rust/Cargo 1.94.1 với native-step đạt 34, bỏ qua benchmark_disk_preview và tiles_real_windows. Kiểm thử cad_session_api chạy với dữ liệu riêng. TypeScript đạt khi chạy không ghi cache. Build tuần tự bằng `npm.cmd --prefix web run build` rồi `cargo build --offline --features native-step --bin ai-hub`. Không chạy song song vì Rust nhúng tệp từ web/out.
- Chưa có số đo GPU hoặc kiểm tra bằng cửa sổ desktop. Khi triển khai, giữ bản cài và dữ liệu phiên trước nâng cấp. Kiểm thử trên bản sao rồi mới dùng phiên gốc. Nếu phát hiện sai lệch, bỏ bản nháp, không áp dụng thay đổi, quay lại bộ FE và BE ổn định cùng phiên bản.

## 1. Xác định lỗi gốc

- Ảnh cho thấy thân hộp lỗi ở bước 8, thao tác cut tạo hai khe sâu và một khe nông trên mỗi vách. Báo cáo có 10/11 chi tiết và một phép đo 332 × 412 × 170 mm so với 320 × 400 × 170 mm. Chưa xác nhận hai thông tin thuộc cùng một lượt hoặc phần chênh do phụ kiện.
- Tìm bản ghi theo tên chi tiết, thời điểm và mã yêu cầu. Sao chép dữ liệu hình học tối thiểu sang thư mục kiểm thử, bỏ nội dung chat và đường dẫn riêng. Dùng `node web/scripts/replay-cad.mjs <project.trace.json>` với dịch vụ hình học cục bộ. Không sửa hoặc xóa phiên thật. Ghi phiên bản FE, BE, OCCT và dữ liệu còn thiếu.
- Đối chiếu lệnh AI, kết quả dịch tại `web/src/lib/cad/cad-program.ts`, dữ liệu trước `solidRequest` và phản hồi Native nếu có. Ghi ID thân, Sketch, phép đùn gốc, pháp tuyến, vị trí, hướng, chiều sâu và support. Xác định nơi đầu tiên làm sai. Nếu FE chặn trước khi gọi API, ghi rõ điểm dừng.
- Tạo bài thử độc lập có 11 chi tiết, lỗi bước 8 và một mẫu đúng để so sánh. Giữ thêm mẫu đối chứng có kích thước thân đúng nhưng phụ kiện nhô ra. Đo theo mục 6 trước khi sửa.

## 2. Không trộn các lượt dựng

Trong `web/src/components/features/cad-editor/ai-cad-pane.tsx`, biến `partial` có thể giữ lượt trước khi `verifyGeometry` từ chối lượt mới. Nhánh xử lý lỗi ghép số lượng trong `partial` với thông báo mới. Đây là giả thuyết có cơ sở từ mã, cần kiểm chứng bằng bản ghi.

- Viết kiểm thử lượt A thiếu thân, lượt B dựng đủ nhưng vượt kích thước. Gắn số chi tiết, lỗi, kích thước, dữ liệu hiển thị và kết quả lưu cùng mã phiên, phiên bản và lượt dựng. Giữ B ở dạng chờ kiểm tra nếu hợp lệ về hình học, phân biệt với A và bản đã áp dụng.
- Hiển thị rõ bản đang xem và lý do chưa thể áp dụng. Mở lại chat hoặc nhấn “Mở lại bản vẽ” phải về đúng bản. Kiểm tra phản hồi đến muộn, xung đột phiên bản, hủy và khởi động lại. Nếu đổi định dạng lưu, kiểm thử đọc dữ liệu cũ.

## 3. Xử lý INVALID_SUPPORT tại nguồn

- Mở rộng chẩn đoán hiện có trong `web/src/lib/cad/mscad.ts`. Phân biệt thiếu Sketch, khối gốc không phải đùn, kiểu thao tác không hỗ trợ liên kết, mặt phẳng không song song và hướng cắt sai. Đối chiếu quy tắc FE với Rust và OCCT. Không nới sai số để bỏ qua lỗi.
- Chỉ thử sửa cục bộ trên bản sao khi suy ra được duy nhất mặt, hướng và phạm vi cắt. Không tự đổi mọi liên kết sang fixed hoặc đổi cắt xuyên thành cắt nông. Nếu đổi làm mất quan hệ thiết kế, đưa ra đề xuất để duyệt. Giữ nguyên ID, ràng buộc, phần đã khóa và Sketch dùng chung.
- Dựng lại, kiểm tra khối kín, thể tích, vị trí và số khe từng vách, chiều sâu, không cắt nhầm vách đối diện. Đối chiếu với mẫu đúng và ghi thay đổi có thể hoàn tác. Nếu chưa đủ căn cứ, chuyển sang bước 4 và 5.

## 4. Xem và sửa đúng vị trí

- Ưu tiên dùng kết quả hợp lệ gần nhất của cùng chuỗi thao tác. Nếu chưa có, thử dựng riêng các bước 1–7 đúng một lần khi bước 8 lỗi. Nếu bước 7 cũng lỗi, chỉ dùng mốc hợp lệ đã xác minh. Nếu không còn mốc, giữ bản hoàn chỉnh trước đó với nhãn rõ ràng.
- Hiện “Thân hộp · Đến bước 7 · Chưa cắt khe” cùng 10 chi tiết độc lập. Đánh dấu bước 8 trong cây và tô Sketch khi có đủ tọa độ. Bấm lỗi để đưa vùng đó vào tầm nhìn. Không tự bịa vị trí nếu thiếu dữ liệu. Phần phụ thuộc chưa thể dựng phải ghi “Đang chờ”.
- Tách hình xem tạm khỏi dữ liệu dùng để đo, tính số chi tiết đạt, lưu chính thức và xuất STEP, PDF, DXF. Thử lỗi ở bước đầu, bước giữa và bước cuối, sửa thành công rồi hoàn tác, hủy và mở lại.

## 5. Kiểm tra đúng đối tượng trước khi áp dụng

- Ghi phạm vi kích thước dự kiến theo ID chi tiết hoặc toàn cụm, trục và đơn vị. Giữ quy ước toàn cụm cho dữ liệu cũ. Đo thân và cụm cùng hệ tọa độ, chỉ rõ chi tiết tạo biên cực trị ở mỗi phía. Không đổi trục hoặc co toàn mô hình để làm số đo khớp.
- Nếu yêu cầu là kích thước phủ bì, phụ kiện vượt biên vẫn là sai. Nếu chỉ yêu cầu thân hộp, báo riêng phần nhô. Nếu chưa rõ phạm vi và hai cách hiểu làm đổi thiết kế, yêu cầu xác nhận. Giữ ngưỡng sai số hiện có trừ khi có yêu cầu dung sai riêng.
- Chỉ gọi AI khi cần. Gửi đúng bước, mặt phẳng, phép đo và ràng buộc liên quan. Dùng chung giới hạn tối đa 3 lượt sửa cho một yêu cầu, dừng sớm khi lỗi lặp và không cải thiện. Không gọi lại khi mở bản nháp. Kiểm tra cả trường hợp dựng đủ nhưng sai số đo sau khi hết lỗi hình học.

## 6. Đo và tối ưu độ mượt

Các ngưỡng dưới đây là mục tiêu đề xuất, chưa phải kết quả đo. Đo cùng máy, kích thước cửa sổ, chế độ hiển thị và bản build phát hành. Ghi CPU, GPU, RAM. Tách thời gian chờ AI khỏi dựng hình, giải mã và vẽ khung đầu. So sánh 10 lần mở mới và 10 lần mở lại cho mẫu hộp, thêm cụm lớn có sẵn để kiểm tra tải.

| Chỉ số | Mục tiêu nghiệm thu |
|---|---|
| Phản hồi khi bấm Dừng, chọn chi tiết, đổi tab | 95% thao tác phản hồi trong 100 ms trên ít nhất 50 thao tác. Sau hủy không áp dụng kết quả muộn. |
| Xoay và thu phóng khi đang dựng | 95% khung hình trong 33 ms trên mẫu hộp khi thao tác liên tục 30 giây. Ghi riêng các lần đứng hình trên 100 ms. |
| Mở lại và sửa một bước | Không dựng lại 10 phụ kiện độc lập khi chỉ sửa thân và bộ nhớ đệm còn hợp lệ. Trung vị thời gian đến hình đầu tiên không tăng so với mốc ban đầu. |
| Vòng đời tài nguyên | Sau 20 vòng mở, đổi tab, dừng và đóng, không còn tác vụ treo, bộ lắng nghe trùng hoặc số tài nguyên GPU tăng liên tục. |

- Đo trước khi đổi kiến trúc. Kiểm tra thời gian ở `buildProject`, OCCT, `geometry-cache.ts`, `model-viewer.ts` và khâu cập nhật React. Ưu tiên dùng lại bộ nhớ đệm hiện có, gom cập nhật theo khung hình và bỏ kết quả quá hạn.
- Tái dựng chi tiết lỗi và các phần phụ thuộc thực sự thay đổi. Chỉ triển khai tiếp tục giữa các bước trong cùng khối nếu OCCT giữ được trạng thái phù hợp, có kiểm soát bộ nhớ và cho kết quả tương đương dựng lại từ đầu. Không dùng lưới xem trước làm khối gốc.

## 7. Điều kiện phát hành

- Chạy các bài liên quan trong `web/scripts` gồm test-mscad, test-cad-program, test-ai-cad, test-cad-trace, test-geometry-cache, test-assembly và reply-preview. Chạy TypeScript, build web và `cargo test --offline --features native-step --bin ai-hub api::cad:: -- --test-threads=1` khi có môi trường Native. Ghi số đạt, lỗi và bỏ qua riêng.
- Trên bản desktop dùng đúng backend đã build, kiểm tra cả bật và tắt “Xem từng chi tiết”, chuyển tab, mất kết nối, dừng khi AI kiểm tra ảnh, mở lại bản nháp, sửa rồi lưu .mscad, xuất và đọc lại STEP. So sánh số khối, các khe và kích thước. Thử thêm bản đèn cũ để tránh hồi quy.
- Chỉ kết luận đã xử lý ca gốc khi có bằng chứng phát lại trước và sau, đối chiếu hình học và số đo hiệu năng. Nếu không đạt, giữ bản hoàn chỉnh trước đó, tắt nhánh tự sửa mới hoặc quay lại bản build đã kiểm chứng. Cập nhật từng dòng bằng chứng theo kết quả thực tế.
