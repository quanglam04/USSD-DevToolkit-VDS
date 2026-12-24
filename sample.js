// USSD DevToolkit – bộ test case mẫu và hướng dẫn cho AI (menu ⋯ → Mẫu test case).
// Chạy trước panel.js, cùng môi trường content script, nên panel đọc được window.__ussdDTSample.
// Muốn sửa mẫu thì sửa ở đây: nội dung màn hình chỉ là minh hoạ, thay bằng màn thật của kịch bản.
(() => {
  // Mỗi case dùng đúng định dạng mà Import đọc: mảng các object { name, group, jira, msisdn, note, steps: [{ input, mode, expect }] }
  const cases = [
    // ---------- Điều hướng menu ----------
    {
      name: 'Menu chính hiển thị đủ lựa chọn',
      group: 'Mẫu - Điều hướng',
      jira: '',
      msisdn: '',
      note: 'Happy path: quay mã, so nguyên màn hình menu (khớp chính xác). Dùng "khớp chính xác" cho màn cố định.',
      steps: [
        { input: '*2309*01#', mode: 'equals', expect: 'Welcome to HaloPesa\n1. Send Money\n2. Withdraw Cash\n3. Buy Airtime\n4. Pay Bills\n5. My Account' },
      ],
    },
    {
      name: 'Chọn lựa chọn không có trong menu',
      group: 'Mẫu - Điều hướng',
      jira: '',
      msisdn: '',
      note: 'Ngoại lệ điều hướng: chọn số ngoài menu (9), rồi chữ (a). Màn lỗi chỉ cần chứa thông báo nên dùng "chứa".',
      steps: [
        { input: '*2309*01#', mode: 'contains', expect: 'Welcome to HaloPesa' },
        { input: '9', mode: 'contains', expect: 'Invalid choice' },
        { input: 'a', mode: 'contains', expect: 'Invalid choice' },
      ],
    },
    {
      name: 'Quay lại menu trước bằng 0',
      group: 'Mẫu - Điều hướng',
      jira: '',
      msisdn: '',
      note: 'Điều hướng ngược: vào menu con rồi bấm 0 phải về đúng menu chính.',
      steps: [
        { input: '*2309*01#', mode: 'any', expect: '' },
        { input: '1', mode: 'contains', expect: 'Send Money' },
        { input: '0', mode: 'equals', expect: 'Welcome to HaloPesa\n1. Send Money\n2. Withdraw Cash\n3. Buy Airtime\n4. Pay Bills\n5. My Account' },
      ],
    },

    // ---------- Chuyển tiền ----------
    {
      name: 'Chuyển tiền thành công',
      group: 'Mẫu - Chuyển tiền',
      jira: 'CORE-0000',
      msisdn: '',
      note: 'Happy path đủ luồng. Biến #RECEIVER, #PIN lấy từ tab Cấu hình. Màn xác nhận có số tiền, tên, phí thay đổi nên dùng {số} {chữ} {bất kỳ}. Bước cuối dùng regex để kiểm mã giao dịch.',
      steps: [
        { input: '*2309*01#', mode: 'any', expect: '' },
        { input: '1', mode: 'equals', expect: 'Send Money\n1. To HaloPesa number\n2. To other network\n0. Back' },
        { input: '1', mode: 'contains', expect: 'Enter mobile number' },
        { input: '#RECEIVER', mode: 'contains', expect: 'Enter amount' },
        { input: '10000', mode: 'equals', expect: 'Send {số} TZS to {chữ} {bất kỳ}\nFee: {số} TZS\nEnter PIN to confirm' },
        { input: '#PIN', mode: 'regex', expect: 'Transaction ID: [A-Z0-9]{10}\\nNew balance: {số} TZS' },
      ],
    },
    {
      name: 'Chuyển tiền - số tiền ngoài giới hạn (giá trị biên)',
      group: 'Mẫu - Chuyển tiền',
      jira: '',
      msisdn: '',
      note: 'Giá trị biên và dữ liệu sai: min-1, max+1, chữ, số 0 đầu, rồi đúng min (phải cho đi tiếp). Giả định hệ thống cho nhập lại trong cùng phiên.',
      steps: [
        { input: '*2309*01#', mode: 'any', expect: '' },
        { input: '1', mode: 'any', expect: '' },
        { input: '1', mode: 'any', expect: '' },
        { input: '#RECEIVER', mode: 'contains', expect: 'Enter amount' },
        { input: '99', mode: 'contains', expect: 'Minimum amount is {số} TZS' },
        { input: '5000001', mode: 'contains', expect: 'Maximum amount is {số} TZS' },
        { input: 'abc', mode: 'contains', expect: 'Invalid amount' },
        { input: '0100', mode: 'contains', expect: 'Invalid amount' },
        { input: '100', mode: 'contains', expect: 'Enter PIN to confirm' },
      ],
    },
    {
      name: 'Chuyển tiền - số điện thoại sai định dạng',
      group: 'Mẫu - Chuyển tiền',
      jira: '',
      msisdn: '',
      note: 'Kiểm tra dữ liệu: số quá ngắn, có chữ. Không được sang bước nhập số tiền.',
      steps: [
        { input: '*2309*01#', mode: 'any', expect: '' },
        { input: '1', mode: 'any', expect: '' },
        { input: '1', mode: 'contains', expect: 'Enter mobile number' },
        { input: '12345', mode: 'contains', expect: 'Invalid mobile number' },
        { input: '07abc12345', mode: 'contains', expect: 'Invalid mobile number' },
      ],
    },
    {
      name: 'Chuyển tiền - sai PIN',
      group: 'Mẫu - Chuyển tiền',
      jira: '',
      msisdn: '',
      note: 'Quy tắc nghiệp vụ: PIN sai phải báo lỗi và còn số lần thử. Bước cuối dùng "không chứa" để chắc chắn giao dịch không thành công.',
      steps: [
        { input: '*2309*01#', mode: 'any', expect: '' },
        { input: '1', mode: 'any', expect: '' },
        { input: '1', mode: 'any', expect: '' },
        { input: '#RECEIVER', mode: 'any', expect: '' },
        { input: '1000', mode: 'contains', expect: 'Enter PIN to confirm' },
        { input: '0000', mode: 'regex', expect: 'Wrong PIN\\. You have [1-9] attempts? left' },
        { input: '1111', mode: 'not_contains', expect: 'Transaction ID' },
      ],
    },
    {
      name: 'Chuyển tiền - số dư không đủ',
      group: 'Mẫu - Chuyển tiền',
      jira: '',
      msisdn: '',
      note: 'Quy tắc nghiệp vụ: số tiền lớn hơn số dư thì không được hiện màn nhập PIN ("không chứa").',
      steps: [
        { input: '*2309*01#', mode: 'any', expect: '' },
        { input: '1', mode: 'any', expect: '' },
        { input: '1', mode: 'any', expect: '' },
        { input: '#RECEIVER', mode: 'any', expect: '' },
        { input: '4999999', mode: 'not_contains', expect: 'Enter PIN to confirm' },
      ],
    },

    // ---------- Tài khoản ----------
    {
      name: 'Xem số dư',
      group: 'Mẫu - Tài khoản',
      jira: '',
      msisdn: '',
      note: 'Màn kết quả có số dư và thời gian thay đổi: {số} cho số tiền, {bất kỳ} cho phần ngày giờ.',
      steps: [
        { input: '*2309*01#', mode: 'any', expect: '' },
        { input: '5', mode: 'contains', expect: '1. Check Balance' },
        { input: '1', mode: 'contains', expect: 'Enter PIN' },
        { input: '#PIN', mode: 'equals', expect: 'Your balance is {số} TZS\nAs of {bất kỳ}' },
      ],
    },
  ];

  // Prompt dán cho AI (ChatGPT, Claude…) để AI thiết kế test case theo đúng định dạng import được
  const prompt = `Bạn là tester thiết kế test case cho dịch vụ USSD. Kết quả sẽ được import vào extension "USSD DevToolkit" để tự chạy trên Emulator.

## Luồng cần test
[MÔ TẢ LUỒNG Ở ĐÂY: mã USSD, các màn hình theo thứ tự (dán nguyên văn nếu có), quy tắc nghiệp vụ, giới hạn số tiền, số lần nhập sai PIN, tài liệu / ticket liên quan…]

## Định dạng bắt buộc
Trả về DUY NHẤT một mảng JSON (không giải thích, không markdown), mỗi phần tử là một test case:
{
  "name": "Tên ngắn, nói rõ tình huống",
  "group": "Thư mục, dùng ' - ' để tạo thư mục con, vd 'Chuyển tiền - Ngoại lệ'",
  "jira": "Mã ticket nếu có, không thì để trống",
  "msisdn": "",
  "note": "Mục đích của case: kiểm tra điều gì, kỹ thuật thiết kế nào",
  "steps": [ { "input": "phím gửi", "mode": "kiểu so", "expect": "màn hình mong đợi" } ]
}

Quy tắc:
- Mỗi case chạy trong một phiên USSD mới: bước đầu tiên luôn là quay mã USSD (vd *2309*01#).
- Mỗi bước = một lần gửi (input) + màn hình trả về sau lần gửi đó (expect). Xuống dòng trong màn hình viết là \\n.
- "mode" là một trong:
  - "equals": khớp chính xác cả màn hình. Dùng cho màn cố định (menu, màn xác nhận).
  - "contains": màn hình chứa đoạn expect. Dùng cho màn dài hoặc chỉ cần kiểm một thông báo.
  - "not_contains": màn hình KHÔNG được chứa đoạn expect. Dùng để chặn kết quả sai (vd không được hiện "Enter PIN" khi số dư không đủ).
  - "regex": biểu thức chính quy (JavaScript, cờ m), nhớ escape \\\\ trong JSON. Dùng cho mã giao dịch, định dạng phức tạp.
  - "any": không kiểm, chỉ đi qua bước. Dùng cho bước đã được kiểm ở case khác; khi đó expect để "".
- Phần thay đổi trong expect dùng placeholder (được cả trong equals, contains, not_contains, regex):
  - {số}: một số, có thể có dấu phẩy nhóm 3 chữ số và phần thập phân (vd 65,200 hoặc 1500.50).
  - {chữ}: một từ, không chứa khoảng trắng, không được trống.
  - {bất kỳ}: phần còn lại của dòng, gì cũng được (kể cả trống).
- Biến chỉ dùng trong "input", viết #TÊN_IN_HOA (vd #PIN, #RECEIVER). Không bao giờ ghi PIN thật vào case. Cuối câu trả lời KHÔNG cần liệt kê biến; tester tự khai báo ở tab Cấu hình.
- Extension tự kiểm "luật chung" ở mọi bước (màn chỉ có "Success", bảo trì / timeout, biến chưa thay giá trị, dấu nháy nhân đôi, lỗi font, menu trùng lựa chọn, số sai định dạng, vượt giới hạn ký tự), nên không cần viết case riêng cho những lỗi này.
- Một case chỉ kiểm một tình huống. Các bước dẫn đường tới màn cần kiểm dùng "any" hoặc "contains" ngắn.
- Không bịa nội dung màn hình: nếu không biết chính xác thì dùng "contains" với cụm từ chắc chắn có, hoặc placeholder.

## Phải phủ đủ các nhóm tình huống (nhóm nào không áp dụng thì bỏ)
1. Happy path: mỗi nhánh menu đi tới kết quả thành công.
2. Điều hướng: lựa chọn ngoài menu, nhập chữ ở màn chọn số, quay lại (0), về menu chính (00 nếu có), huỷ ở màn xác nhận.
3. Kiểm tra dữ liệu nhập: sai định dạng, chữ / ký tự đặc biệt, quá ngắn / quá dài, số 0 ở đầu, số âm, số thập phân.
4. Giá trị biên: min-1, min, max, max+1 cho số tiền, độ dài số điện thoại, số lần thử.
5. Quy tắc nghiệp vụ: số dư không đủ, sai PIN, khoá sau N lần sai, hạn mức ngày, chuyển cho chính mình, người nhận không tồn tại / chưa đăng ký, phí giao dịch.
6. Hiển thị: nội dung màn xác nhận đúng số tiền, phí, tên người nhận; màn kết quả có mã giao dịch và số dư mới.

## Ví dụ đúng định dạng (nội dung màn hình chỉ minh hoạ)
`;

  window.__ussdDTSample = { cases, prompt };
})();
