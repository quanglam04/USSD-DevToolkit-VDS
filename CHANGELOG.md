# Lịch sử phiên bản

## 0.9.0 – 23/12/2026
- Đổi tên từ **USSD Auto Test** thành **USSD DevToolkit**.
- Thêm **Tìm biến** (Ctrl+Shift+F): chiếu sáng các node trong kịch bản đang mở có gán / dùng / rẽ theo một biến, phần còn lại làm mờ. Nhãn Gán / Dùng / Rẽ, nhảy node bằng Enter / Shift+Enter, tự cập nhật khi sửa node.
- Ô tìm trống: liệt kê biến được dùng mà không node nào gán trong kịch bản.
- Gợi ý khi gõ sai tên biến (khác hoa thường, gần giống).
- Lỗi "biến chưa được thay giá trị" trong kết quả test có nút **Tìm trong kịch bản**.
- Chỉ đọc graph, vẽ lớp phủ riêng: không sửa kịch bản, không đánh dấu "đã sửa".

## 0.8.3
- Luật chung "số sai định dạng" (vd `11,,951`) luôn báo lỗi, kể cả khi mong đợi ghi nguyên chuỗi đó.
- Placeholder `{số}` chặt hơn: chỉ nhận số có dấu phẩy đúng nhóm 3 chữ số.

## 0.8.x
- Auto test Emulator qua WebSocket STOMP, so kết quả (chứa / khớp chính xác / không chứa / regex / không kiểm), placeholder `{số}` `{chữ}` `{bất kỳ}`.
- Luật chung: "Success" trơn, bảo trì/timeout, biến chưa thay, nháy đôi, lỗi font, menu trùng, vượt giới hạn ký tự.
- Record, Copy bug theo format Jira, thư mục phân cấp, Import/Export, tab Cấu hình theo môi trường.
