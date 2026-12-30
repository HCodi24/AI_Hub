# Dọn tệp thử nghiệm SpaceSift

| Số | Công việc | Điều kiện đạt | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| 1 | Kiểm kê | Xác định 36 tệp chưa theo dõi và nơi lưu mới | done | git status -uall, thư mục root-artifacts chưa tồn tại |
| 2 | Dọn thư mục gốc | Di chuyển đủ tệp, sửa liên kết và quy tắc Git | done | 36 tệp ở target/test-reports/spacesift/root-artifacts, 15 liên kết trong spacesift-multiview.md, cập nhật .gitignore |
| 3 | Đối chiếu | SHA-256 trùng, liên kết mở được và Git bỏ qua tệp | done | 36 cặp trùng .spacesift-evidence/sha256.csv, 15 đích tồn tại, git check-ignore xác nhận cả hai thư mục |
