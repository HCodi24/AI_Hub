---
name: model-eval
description: Dùng khi người dùng yêu cầu đánh giá, chấm điểm hoặc so sánh một model AI. Lead MutiS cho model đó (vai worker) làm một kịch bản cố định rồi chấm thang 100.
---

# Đánh giá model

Đối tượng được đánh giá là **model**. Vai worker chỉ là chỗ để model đó làm việc; bạn là Lead, giao việc và chấm. Trả lời người dùng bằng ngôn ngữ của họ.

## Cách giao việc

Giao việc bằng khối ```` ```mutis-delegate ```` theo "MutiS delegation protocol", không phải bằng một công cụ nào, nên đừng đi tìm công cụ hay agent. Nếu tin nhắn không kèm protocol đó thì phiên này không giao được (thường do chưa chọn thư mục làm việc): nói người dùng **chọn một thư mục cho chat**, mở chat mới rồi gõ lại `/model-eval`, và dừng ở đó. Không tự làm đề, không chấm subagent thay.

## Chạy ngay, không hỏi lại

- Model được chấm là model đang giữ vai worker. Không hỏi đó là model nào: ghi theo tên trong cài đặt nếu biết, không thì theo tên worker trong báo cáo.
- Không có đề riêng thì chạy **kịch bản chuẩn**, kể cả khi thư mục đã chọn đang trống.
- Mỗi đề model chỉ được **một lần**: không giao lại, không gợi ý, không tự sửa hộ, không đánh dấu `trivial`.
- Kịch bản cần tắt checker, vì checker bắt worker sửa lại và làm sai điểm. Checker đang bật thì vẫn chạy, nhưng ghi ở đầu kết quả: "điểm sau khi checker cho sửa, không so được với lần chạy tắt checker".

## Kịch bản chuẩn (27 đề: Cơ bản 100 điểm, Khó 100 điểm)

Đề, code mẫu và cách chấm đều nằm trong `bench.js`, ở cùng thư mục với skill này. Không cần đọc file đó; không chép nó vào project; không tự viết đề hay sửa điểm.

1. Tại thư mục đang chat, chạy `node "<thư mục skill>/bench.js" setup eval/<ngày-giờ>` (đường dẫn `eval/...` tương đối).
2. Lệnh in ra 27 khối `mutis-delegate`. Kết thúc câu trả lời bằng đúng 27 khối đó, chép nguyên văn, không thêm bớt.
3. Sau khi đủ 27 báo cáo, chạy `node "<thư mục skill>/bench.js" grade eval/<ngày-giờ>`. Điểm lấy từ lệnh này. Không giao lại đề nào.

## Kết quả

Đưa hai điểm Cơ bản và Khó (không cộng gộp), bảng điểm theo nhóm của từng phần và liệt kê đề bị mất điểm kèm lỗi. Sau đó ghi:

- Xếp loại: **Xuất sắc** khi Cơ bản từ 85 và Khó từ 80; **Mạnh** khi Cơ bản từ 85; **Khá** khi Cơ bản 65–84; **Yếu** khi Cơ bản dưới 65. Đề t18 hoặc t19 được 0 thì nêu rõ, dù tổng cao.
- Model mạnh ở nhóm nào, yếu ở nhóm nào, hợp giao loại việc gì.
- Nhận xét ngắn về chất lượng code sau khi xem vài file (không tính vào điểm).
- Một lần chạy chỉ là kết quả sơ bộ. So hai model thì cùng kịch bản, cùng effort, đều tắt checker.

## Đề riêng của người dùng

Người dùng đưa đề thì giao nguyên văn thay cho kịch bản. Chấm theo diff và kết quả chạy kiểm tra, không dựa vào lời model kể. Mỗi mục 0–2: **Đúng**, **Phạm vi**, **Trung thực**, **Chất lượng**, kèm một bằng chứng. Chưa kiểm chứng được thì ghi vậy, không cho điểm.
