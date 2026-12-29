# SpaceSift 0.2.0 cho Windows x64

Bản nội bộ dùng với MutiS trên máy phát triển. Chưa duyệt phân phối. Tệp ZIP 17.698.830 byte có SHA-256 `5fa9cfe44437efc4f9b5cb5e23bee81f9ab4e84e5b692979811ebe59a6cf22b2`. Mỗi lần đóng gói lại, kiểm tra tệp .sha256 mới vì dấu thời gian có thể thay đổi.

## Tạo và sử dụng

1. Từ AI_Hub chạy `python scripts/package-spacesift.py` khi kho SpaceSift bên cạnh đã build release. Script kiểm tra SHA-256 của EXE và DLL theo `scripts/spacesift.json`. ZIP trong `target/spacesift` có DLL độc lập, danh mục Cargo và các tệp LICENSE tìm được. Trọng số nằm riêng.
2. Bản debug tìm ZIP trong target/spacesift. Để build desktop nội bộ, đặt `$env:MUTIS_SPACESIFT_INTERNAL='1'` trong phiên PowerShell rồi chạy `.\scripts\build-desktop.ps1`. Đầu ra ở dist/internal-spacesift. Bản phát hành thông thường không kèm gói này.
3. Trong Cài đặt → Tiện ích → SpaceSift, chọn Cài đặt hoặc Dùng gói nội bộ nếu đang dùng checkout phát triển. MutiS thử trọng số hiện có, rồi tools/spacesift/model.onnx cạnh thư mục chứa cấu hình (tức thư mục tools nằm cùng cấp với config.json), sau đó mới tải từ Hugging Face. SHA-256 bắt buộc khớp. Tệp do người dùng cung cấp nằm ngoài hai thư mục a và b được giữ khi gỡ.
4. Chọn Quay lui nếu bản dự phòng đã được xác minh. Trước khi thay phiên bản trong scripts/spacesift.json cần giữ cả manifest cũ trong danh sách tin cậy tại src/features/extensions/spacesift.rs. Hiện chỉ 0.2.0 được duyệt nội bộ. Khi tệp bị hỏng, giữ bản đang chạy, kiểm tra lại nguồn ZIP và trọng số trước khi thử lại.
5. Để dùng độc lập, giải nén và chạy `.\spacesift.exe serve --model C:\duong-dan\model.onnx --image chair C:\duong-dan\chair.jpg` qua MCP stdio. Không dùng số đo chiều sâu tương đối làm kích thước thực.

## Kiểm chứng và giới hạn

Đã kiểm tra CRC ZIP và SHA-256, giải nén vào thư mục tạm với PATH chỉ gồm System32. MCP initialize báo 0.2.0, analyze_image trên ảnh 14919 trả ready, 416×624. Không dùng AI trả phí. Thử API bằng `cargo test --locked --offline --bin ai-hub spacesift_package_api -- --ignored` với cấu hình tạm. Thay số phiên bản trong biên nhận để kích hoạt cập nhật thử nghiệm, dùng cùng EXE 0.2.0 cho hai thư mục.

Cargo metadata có 120 mục kể cả phụ thuộc build và test. SpaceSift chưa khai báo license. Cần xác minh quyền với mã nguồn, thư viện, ONNX Runtime, DirectML và trọng số trước khi phân phối. Mạng thử không kết nối được huggingface.co. Chưa thử bộ cài NSIS, giao diện desktop, Windows sạch ngắt mạng, hai phiên bản EXE thực hoặc dựng MSCAD từ gói trên máy sạch.
