# USSD DevToolkit (extension, bản 0.17.0)

Bộ công cụ cho USSD trên CMS (trước đây tên là USSD Auto Test):
- **Auto test**: tự bấm Emulator, so màn hình trả về với kết quả mong đợi, đánh dấu từng bước đúng/sai và sinh nội dung bug theo format Jira.
- **Tìm biến** (Ctrl+Shift+F): chiếu sáng các node trong kịch bản đang mở có gán / dùng / rẽ theo một biến; tích **Chứa chuỗi** để tìm chữ bất kỳ (không phân biệt hoa thường) trong nội dung node và nhãn cạnh.
- **So sánh kịch bản**: chụp Nguồn (bản mới, vd staging) và Đích (bản cần cập nhật, vd sandbox) rồi đối chiếu: biết Đích cần sửa gì để giống Nguồn, thay đổi được tô lên graph.
- **Soát lỗi kịch bản**: liệt kê chỗ có thể sai trong kịch bản đang mở (node cụt, node không đi tới được, thiếu nhánh `default`, nhãn trùng / chồng nhau, regex sai, node gọi API thiếu nhánh `BACK` / `"ERROR"` / `"NOK"` / `"TIMEOUT"`…), gom theo nhóm thu gọn được, và tô lên graph.

Extension không sửa code CMS và không sửa kịch bản: phần tìm biến, so sánh và soát lỗi chỉ đọc graph và vẽ một lớp phủ riêng lên trên.

Chạy được trên các môi trường:

| Môi trường | Domain |
|---|---|
| Staging | `*.kdqt.vn` |
| Sandbox | `*.halopesa.co.tz` |
| UAT | `*.halopesa.tz` |

## Tải về
Vào mục **Releases** của repo, tải file `ussd-devtoolkit-vX.Y.Z.zip` của bản mới nhất rồi giải nén. Danh sách thay đổi xem ở `CHANGELOG.md`.

## Cài đặt

**Firefox (bản 128 trở lên)**
1. Giải nén file zip.
2. Mở `about:debugging#/runtime/this-firefox`, bấm **Load Temporary Add-on…**, chọn file `manifest.json`.
3. Mở `about:addons`, vào **USSD DevToolkit → Permissions**, bật quyền cho các domain ở bảng trên.
4. Tải lại (F5) trang CMS.

Add-on dạng tạm sẽ bị gỡ khi tắt Firefox, nên mở lại trình duyệt thì phải làm lại bước 2.
Test case và biến vẫn được giữ lại, vì extension lưu thêm một bản vào localStorage của trang CMS.

**Chrome / Edge / Cốc Cốc**
1. Mở `chrome://extensions`, bật **Developer mode**.
2. Bấm **Load unpacked**, chọn thư mục đã giải nén.
3. Tải lại (F5) trang CMS.

## Sử dụng
Mở nút **DevToolkit** (góc dưới bên trái). Các công cụ nằm ở bốn tab **Test case**, **Tìm**, **So sánh**, **Soát lỗi**. Nút **?** trên mỗi màn hiện hướng dẫn cho màn đó; hướng dẫn đầy đủ ở menu **⋯ → Chú thích đầy đủ**.

**Mẫu test case / nhờ AI thiết kế test**: menu **⋯ → Mẫu test case (cho AI)**. Bấm **Copy prompt cho AI**, dán vào ChatGPT / Claude, điền mô tả luồng; AI trả về JSON để **⋯ → Import**. Cũng có nút copy / tải file JSON mẫu. Bộ mẫu nằm trong `sample.js`, sửa ở đó để đổi mẫu cho cả nhóm.

## Cập nhật lên bản mới
Bản 0.9.0 thêm file `graph.js`, bản 0.14.0 thêm file `sample.js`, nên phải giải nén đủ cả thư mục. Test case và cấu hình cũ vẫn giữ nguyên.

1. Giải nén đè lên thư mục cũ.
2. Firefox: bấm **Reload** trong `about:debugging`. Chrome: bấm nút ↻ trong `chrome://extensions`.
3. Tải lại (F5) trang CMS.

## Phát hành bản mới (cho người bảo trì)
1. Tạo nhánh `release/vX.Y.Z` từ `main`.
2. Sửa code, tăng `version` trong `manifest.json`, thêm mục `## X.Y.Z` ở đầu `CHANGELOG.md`.
3. Mở Pull Request vào `main`. GitHub Actions kiểm tra version đã có mục trong CHANGELOG chưa.
4. Merge PR. GitHub Actions tự tạo tag `vX.Y.Z` và Release kèm file `ussd-devtoolkit-vX.Y.Z.zip`.

Theo dõi bản mới: bấm **Watch → Custom → Releases** trên repo.
