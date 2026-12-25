# Lịch sử phiên bản

## 0.18.0 – 25/12/2026
- **Sửa: Auto test báo "Không nhận được màn hình" trước khi API kịp trả về.** Thời gian chờ màn hình trước đây cố định 30s, nên API cần 60s mới có phản hồi (vd test nhánh `TIMEOUT`) bị báo lỗi sai.
  - Thêm ô **Thời gian chờ màn hình tối đa (giây)** ở **⋯ → Cấu hình**, đặt riêng cho từng môi trường (5–600s). Nên đặt lớn hơn timeout API lâu nhất của kịch bản.
  - Mặc định tăng từ 30s lên **90s**. Cấu hình cũ chưa có ô này cũng dùng 90s.
  - Lời báo khi hết thời gian chờ ghi rõ ngưỡng đang dùng và chỗ để tăng.
- **Bộ đếm khi đang chờ**: thanh chạy và màn Kết quả hiện *đang chờ màn hình 35s / 90s*, để biết tiện ích vẫn đang đợi chứ không bị treo.

## 0.17.0 – 24/12/2026
- **Soát lỗi: danh sách gom theo nhóm**, bấm tên nhóm để thu gọn / mở:
  - Node gọi API (HTTP / HTTP_MENU / MENU)
  - Nhánh default
  - Luồng đi (node cụt, không tới được…)
  - Nhãn cạnh (trùng, chồng nhau, regex…)
  - Màn hình và menu
- Mỗi nhóm ghi số lỗi / cảnh báo / gợi ý; nhóm có mức nặng nhất đứng đầu. Có nút **Thu gọn hết / Mở hết**; trạng thái thu gọn được nhớ lại.
- **Bấm vào bất kỳ chỗ nào trên một dòng** (cả phần mô tả) là nhảy tới vị trí đó trên graph, không cần bấm đúng dòng tiêu đề. Đang bôi đen chữ để copy thì không nhảy.
- **Trước / Sau** đi lần lượt theo thứ tự dòng trên danh sách. Soát xong thì tô dòng đầu tiên. Dòng đang tô nằm khuất thì danh sách tự cuộn tới; nằm trong nhóm đang thu gọn thì nhóm tự mở ra.
- **Copy báo cáo** cũng chia theo nhóm.

## 0.16.0 – 24/12/2026
- **Soát lỗi: thêm quy ước cho node gọi API** (mức Cảnh báo). Mỗi kết quả đặc biệt phải có nhánh riêng, không để rơi vào default:
  - `@HTTP_MENU` thiếu nhánh `BACK`: khách bấm `#` ở trang đầu (trang 0) thì HTTP_MENU trả về BACK.
  - `@HTTP_MENU` thiếu nhánh `"ERROR"`: danh sách trả về rỗng.
  - `@MENU` thiếu nhánh `"NOK"`: khách chọn ngoài khoảng, hoặc không load được danh sách.
  - `@HTTP` (gọi API) thiếu nhánh `"TIMEOUT"`.
- Nhánh được tính là có nếu nhãn không nháy trùng tên (không phân biệt hoa thường, vd `BACK`) hoặc nhãn regex khớp (vd `"NOK|ERROR"`). Nhận ra cả lệnh nằm sau `^`, vd `@CLEAR:#X ^ @HTTP:API`.

## 0.15.0 – 24/12/2026
- **Soát lỗi kịch bản** (tab mới **Soát lỗi**): đọc kịch bản đang mở và liệt kê chỗ có thể sai, chia ba mức **Lỗi** / **Cảnh báo** / **Gợi ý**:
  - Node cụt: không phải node kết thúc mà không có cạnh đi tiếp.
  - Node không đi tới được từ node Begin nào (node thừa, đứt cạnh vào).
  - Thiếu nhánh `default`: khách nhập ngoài các lựa chọn, hoặc mã trả về / giá trị không khớp nhãn nào thì không có đường đi.
  - Hai cạnh cùng nhãn; nhãn chồng nhau (vd `"1"` và `"[1-3]"`); nhãn regex sai; nhãn không có dấu nháy lạ.
  - Node kết thúc vẫn có cạnh ra; cạnh trỏ tới node không tồn tại; `default_next_state` lệch với cạnh default.
  - Màn hình dài quá giới hạn ký tự (ngay cả khi chưa tính giá trị biến).
  - Menu ghi lựa chọn mà node nhập phía sau không có nhánh riêng, hoặc có nhánh không có trên menu.
- Các vị trí có vấn đề được tô lên graph theo màu mức độ; bấm một dòng hoặc **Trước / Sau** để nhảy tới. Đang tô mà sửa graph thì danh sách tự cập nhật. **Copy báo cáo** để dán vào Jira / review.
- Node Begin có nội dung (vd `overdraft_bundle_sw`) được hiểu là điểm nhảy sang luồng khác nên không bị báo thiếu cạnh ra.

## 0.14.0 – 24/12/2026
- **Mẫu test case (cho AI)** trong menu **⋯**: bộ 9 case mẫu dùng đủ mọi tính năng của định dạng test case, để mọi người copy và để AI thiết kế test.
  - **Copy prompt cho AI**: hướng dẫn định dạng bắt buộc (các trường, 5 kiểu so, placeholder, biến, thư mục), các nhóm tình huống phải phủ (happy path, điều hướng, dữ liệu sai, giá trị biên, quy tắc nghiệp vụ, hiển thị) kèm bộ mẫu. Dán vào ChatGPT / Claude, điền mô tả luồng, AI trả về JSON để Import.
  - **Copy JSON mẫu**, **Tải file .json** (`ussd-testcase-mau.json`), **Import mẫu vào danh sách** (thư mục **Mẫu**).
  - Mẫu phủ: `equals` / `contains` / `not_contains` / `regex` / `any`; `{số}` `{chữ}` `{bất kỳ}` (cả trong regex); biến `#PIN`, `#RECEIVER`; thư mục con; happy path, chọn ngoài menu, quay lại, dữ liệu sai, giá trị biên, sai PIN, số dư không đủ.
- Bộ mẫu và prompt nằm ở file mới `sample.js`: cập nhật phải giải nén đủ cả thư mục.

## 0.13.0 – 24/12/2026
- **Tab công cụ**: ba tab **Test case** | **Tìm** | **So sánh** ngay dưới tiêu đề, chuyển qua lại bằng một cú bấm. Tab Test case nhớ màn đang dở (đang sửa case nào, đang ở Cấu hình…). Chấm tím trên tab cho biết công cụ đó đang tô lên graph.
- **Thanh trên cố định** ở mọi màn, không cần cuộn xuống cuối nữa:
  - Nút **‹ Danh sách** và tên màn ở đầu (thay cho nút Danh sách ở cuối trang).
  - Danh sách: **+ Case mới**, **Record**, **Chạy tất cả** và ô lọc case luôn hiện khi cuộn.
  - Sửa case: nút **Run**, trạng thái "Đã lưu". Kết quả chạy: tổng PASS / FAIL, **Dừng** / **Chạy lại**.
  - Tìm: ô tìm, tổng kết và **‹ Trước / Sau ›**. So sánh: **Đối chiếu**, **‹ Trước / Sau ›**, **Copy báo cáo** (gộp còn một nút).
- **Thanh dưới cố định**: **+ Thêm bước** ở màn Sửa case, **+ Thêm biến** / **Lưu** ở màn Cấu hình.
- **Menu ⋯** gom Cấu hình, Export, Import, Chú thích: hàng nút ở danh sách gọn hơn.
- **Mở lại về đúng chỗ**: mở lại panel (kể cả sau F5) về đúng tab và màn đang dùng dở.
- **Tìm**: **Alt+C** trong ô tìm để bật / tắt Chứa chuỗi; ô tìm trống hiện 5 lần **tìm gần đây** để bấm lại nhanh.
- **Chú thích theo màn**: nút **?** trên thanh trên hiện hướng dẫn của đúng màn đang mở; màn Chú thích đầy đủ chia theo từng công cụ.

## 0.12.0 – 24/12/2026
- **Tìm: chế độ Chứa chuỗi tốt hơn**
  - Không phân biệt hoa thường: gõ `success` ra cả `Success`, `SUCCESS`.
  - Tìm thêm trong **nhãn cạnh**, không chỉ nội dung node. Cạnh khớp được tô lên graph, có mục riêng **Trong nhãn cạnh**, nhảy tới bằng Enter / Shift+Enter như node.
- Ô tìm ghi rõ tìm được gì: placeholder đổi theo chế độ (tên biến, hay chuỗi bất kỳ khi tích **Chứa chuỗi**).
- Bỏ danh sách "Biến được dùng nhưng không có node nào gán" khi ô tìm trống, thay bằng dòng hướng dẫn ngắn.

## 0.11.0 – 23/12/2026
- **So sánh: đổi chiều đọc kết quả** theo đúng luồng đồng bộ staging → sandbox → UAT → prod. **Nguồn** là bản mới, chuẩn để làm theo; **Đích** là bản cần cập nhật. Kết quả cho biết Đích cần sửa gì để giống Nguồn:
  - Dòng **−** (đỏ) là nội dung đang có ở Đích, dòng **+** (xanh) là nội dung của Nguồn cần đưa sang Đích.
  - Mục **Cần thêm vào Đích** (có ở Nguồn, thiếu ở Đích), **Cần xoá khỏi Đích** (có ở Đích, không có ở Nguồn); cạnh ghi rõ nhãn / điểm trỏ tới ở Đích và ở Nguồn.
  - Tô lên graph được cả khi đang mở bản Đích lẫn bản Nguồn; node chỉ có ở bản kia vẽ nét đứt ở vị trí của nó. So trước/sau trong cùng một kịch bản thì graph đang mở được coi là lần chụp sau cùng.
  - Báo cáo copy ghi "Đích cần cập nhật theo Nguồn".
- Header panel hiện **số version** cạnh tên app (đọc từ `manifest.json`), tiện kiểm tra đồng nghiệp đang dùng bản nào.

## 0.10.1 – 23/12/2026
- Sửa lỗi **So sánh** giữa nhiều tab: tab mở từ trước có thể ghi đè mất ô Nguồn vừa chụp ở tab khác. Giờ hai ô luôn được đọc lại trước khi chụp / xoá / đổi chỗ / đối chiếu, và tab này chụp thì tab kia cập nhật ngay, không cần F5.

## 0.10.0 – 23/12/2026
- Thêm **So sánh kịch bản** (nút **So sánh**): hai ô **Nguồn** / **Đích**, bấm để chụp kịch bản đang mở, đủ hai ô thì **Đối chiếu**.
  - Báo node **sửa** (so từng dòng nội dung và các thuộc tính), **thêm**, **xoá**; cạnh **đổi nhãn**, **đổi đích**, thêm, xoá.
  - Node xoá và node thêm có nội dung gần giống nhau được ghi chú "có thể là cùng một node nhưng khác ID" (chưa đồng bộ giữa môi trường).
  - Hai ô được giữ khi F5, chuyển trang hay đổi môi trường: chụp Nguồn ở staging, sang UAT chụp Đích là so được.
  - Mặc định bỏ qua thay đổi vị trí node và khoảng trắng thừa (tắt được).
  - Kịch bản đang mở là bản Đích thì thay đổi được tô lên graph: xanh là thêm, cam là sửa, đỏ nét đứt là node đã xoá (vẽ ở vị trí cũ), tím là cạnh đổi. Nhảy qua từng thay đổi bằng Trước / Sau, tắt bằng Esc.
  - Cảnh báo khi hai bản có tên kịch bản khác nhau.
  - **Copy báo cáo** dạng văn bản để dán vào Jira / checklist deploy.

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
