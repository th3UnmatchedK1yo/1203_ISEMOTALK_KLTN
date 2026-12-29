# Thực nghiệm QA v3 trên FTISU

Xem [thử nghiệm OneVoice, độ bền, micro và hỗ trợ trực tiếp](live-evaluation.md) nếu cần chạy trên bộ tổng hợp hoặc thu phản hồi theo phiên.

Mục tiêu chính là đo chênh lệch tỷ lệ sự kiện tìm đúng giữa D và C trên cùng các cuộc gọi. C có lời thoại, từ khóa và cam kết. D thêm tín hiệu diễn biến cảm xúc của khách. A chỉ có âm thanh, B có cả lời thoại. Giữ A và B để tách giá trị của lời thoại và từ khóa. Đo thời gian máy riêng.

## 1. Kiểm tra bản chạy và độ phủ

Tại FTISU, dùng thư mục nguồn đã cập nhật. Chạy lệnh triển khai sau khi thay đổi đã vào main. Nếu triển khai thành công, có thể bỏ qua bước này.

~~~bash
cd ~/isemotalk-main && git switch main && git pull --ff-only origin main && python3 -u scripts/release_web.py deploy
~~~

Nếu web nội bộ đã qua nhưng tên miền chưa xác nhận, chỉ kiểm tra lại bằng `python3 -u scripts/release_web.py verify`. Sau khi thấy `[PASS] Published`, mở [hướng dẫn](https://isemotalk.app/intro).

~~~bash
cd ~/isemotalk-main
bash scripts/qa_ftisu.sh census
~~~

Lệnh dùng thư mục của dịch vụ web hiện tại để tìm Node và các thư viện. Công cụ đọc DB bằng SQLite chỉ đọc, không đọc nội dung tệp audio, không gọi GPU. Chạy khi ít tải nếu DB lớn. Kết quả không chứa lời thoại, đường dẫn, mã người hay mã cuộc. Mỗi nguồn có thống kê riêng. Kiểm tra khả năng phát audio trước khi lập lịch vì census chỉ kiểm tra thông tin trong DB.

| Trường | Diễn giải |
|---|---|
| eligible, excluded, missing | Đủ điều kiện lấy dữ liệu, bị loại và mã yêu cầu không có trong DB |
| added, added_pct | Số cuộc D bổ sung ít nhất một mốc ngoài từ khóa và tỷ lệ trên toàn bộ cuộc đủ điều kiện |
| extended | D thêm thời lượng sau khi gộp đoạn. Mốc nằm trong đoạn cũ có thể không tăng thời lượng |
| keywordsOnly, neither | Hai cách cùng có từ khóa hoặc cả hai không có gợi ý |
| unknownRole, fallback, noCustomer | Có lượt chưa rõ vai, có từ khóa ở lượt chưa rõ vai, không có lượt nào gán cho khách |

Ba nhóm added, keywordsOnly, neither cộng lại bằng eligible. Khi chưa rõ vai, C và D đều cho xem từ khóa nhưng không quy kết hành vi cho ai. ABSTAIN không được dùng để suy ra cảm xúc. Không bỏ cuộc khó hoặc chỉ giữ ca có added. Số gợi ý thêm tự nó chưa cho biết QA có làm tốt hơn hay không.

## 2. Lập lịch và khóa đáp án

1. Chọn trước tiêu chí lấy mẫu và ngưỡng nghe chính, ví dụ 30 giây ghi âm khác nhau. Chọn thêm thời gian nộp, bỏ sót vi phạm và sự kiện quan trọng làm chỉ số kiểm tra. Dùng riêng cuộc diễn tập để hướng dẫn. Tách mô phỏng, đóng vai và cuộc thực tế thành các đợt. Giá trị real chỉ xác nhận nguồn suy luận.
2. Chỉ dùng dữ liệu được phép xử lý và tài khoản đã phân quyền. Cố định phiên bản mã, mô hình, lời thoại và bản ghi. Không sửa vai, chạy lại hay cập nhật web giữa đợt. Ghi lại mã commit, quy ước kênh, tiêu chí chọn và ca loại. Không đưa dữ liệu cá nhân, tệp đo, khóa hoặc DB lên GitHub.
3. Chuẩn bị bốn người duyệt khác nhau cho mỗi cuộc. Hai người lập đáp án độc lập nghe bản gốc, chưa xem gợi ý hay kết quả, tốt nhất tách khỏi người làm bài. Bắt đầu với một đợt thử 4 hoặc 8 cuộc để kiểm tra quy trình. Chọn số cuộc cho nghiên cứu chính dựa vào biến thiên đợt thử và độ chính xác mong muốn.

Tại FTISU, nhập một mã có thật mỗi dòng rồi lưu. Dùng tên thư mục mới cho mỗi đợt.

~~~bash
cd ~/isemotalk-main
umask 077
nano ~/calls.txt
bash scripts/qa_ftisu.sh census ~/calls.txt
bash scripts/qa_ftisu.sh prepare ~/calls.txt ~/qa01
~~~

Kiểm tra missing và excluded trước khi phát lịch. Lệnh prepare tạo plan.csv, assignments/plan-R01.json đến plan-R04.json, ba bảng đáp án trống và thư mục trials. Mỗi người nhận thứ tự xáo trộn, luân phiên A/B/C/D. Mỗi cuộc có bốn lượt riêng. Nếu có nhiều người hơn, thay lệnh prepare bằng `python3 -I scripts/study_schedule.py ~/calls.txt R01 R02 R03 R04 R05 R06 --seed 1203 --kit ~/qa01`.

Trong PowerShell, dùng bí danh SSH thực tế nếu tên khác ftisu.

~~~powershell
New-Item -ItemType Directory -Force .\qa01\trials | Out-Null
scp -r emotalk@ftisu:qa01/assignments .\qa01\
scp emotalk@ftisu:qa01/gold-a.csv emotalk@ftisu:qa01/gold-b.csv emotalk@ftisu:qa01/gold.csv .\qa01\
~~~

Giao riêng gold-a.csv và gold-b.csv, giữ bản gốc. Hòa giải bất đồng thành gold.csv và khóa trước khi thu kết quả. Dùng [quy ước bảy trường và mốc](studio.md#chấm-bằng-chứng). Đặt cột evidence và critical_events ở định dạng văn bản trước khi nhập để tránh phần mềm bảng tính đổi thành ngày. Lưu CSV UTF-8 phân cách bằng dấu phẩy. Ví dụ `4-8|12-16;32-36` có hai sự kiện. Sự kiện đầu chấp nhận hai khoảng tương đương. Đánh `2` nếu lời hẹn ở khoảng thứ hai là quan trọng. Không tự tạo mốc khi thiếu đáp án.

## 3. Thu và chấm

- Chỉ giao từng người tệp plan của chính họ. Vào [Thử nghiệm QA](https://isemotalk.app/study), chọn **Mở lịch cá nhân**, kiểm tra mã, bấm **Chuẩn bị** và **Bắt đầu đo**. Không mở đối chiếu trước khi xong. Lịch chỉ hỗ trợ thao tác, không khóa người dùng khỏi các trang khác. Nếu tải lại trang, mở lại lịch và chọn lượt kế tiếp đã đối chiếu với các tệp lưu.
- Nghe, đánh dấu các mốc đúng theo nhiệm vụ. Mốc cuối là mốc chính. Nếu đã nghe nhưng chưa thể đánh dấu, chọn lý do. Đừng chọn bừa một mốc. Điền đủ bảy trường, dùng lựa chọn chưa rõ nếu phù hợp. Nộp, tải JSON, kiểm tra tệp rồi sang lượt kế tiếp.
- Gom các tệp trial-*.json vào qa01/trials trên Windows. Không đổi nội dung hoặc để bản tải trùng. Chép đáp án và kết quả về FTISU bằng PowerShell.

~~~powershell
scp .\qa01\gold.csv emotalk@ftisu:qa01/gold.csv
scp -r .\qa01\trials emotalk@ftisu:qa01/
~~~

Tại FTISU, kiểm tra đủ lịch, đáp án và các mốc, rồi xuất vào thư mục mới.

~~~bash
cd ~/isemotalk-main && bash scripts/qa_ftisu.sh score ~/qa01
~~~

Trong PowerShell, thay result-XXXXXXXX bằng tên vừa in. Chỉ mở summary.json ở [So sánh phương pháp](https://isemotalk.app/compare) → **Báo cáo A/B/C/D**. Tệp cases.csv dành riêng cho người phân tích, chứa mã cuộc và số thứ tự sự kiện.

~~~powershell
scp -r emotalk@ftisu:qa01/result-XXXXXXXX .\qa01\
~~~

Chế độ score yêu cầu v3, đủ lịch và có mốc chuẩn cho từng cuộc. Nếu có ca thật sự không thể xác định mốc chuẩn, giữ nguyên danh sách và công bố số ca thiếu mốc. Dùng `python3 -I scripts/study_summary.py ~/qa01/trials --schedule ~/qa01/plan.csv --gold ~/qa01/gold.csv > ~/qa01/partial.json` cho phân tích thăm dò. Khi bỏ trống mốc, cuộc vẫn vào thống kê thời gian nhưng bị loại khỏi tỷ lệ tìm thấy. Không trộn phiên bản hoặc coi lượt thiếu là lượt đã nộp mà không tìm thấy bằng chứng.

## 4. Cách trình bày khi phản biện

- Báo cáo số cuộc, số người, số lượt, tỷ lệ có gợi ý bổ sung và mẫu số có đáp án. Với mỗi cuộc, đếm các sự kiện chuẩn khác nhau có mốc đúng trong mức nghe đã chọn, chia cho tổng sự kiện chuẩn, rồi so D − C và lấy trung bình theo cuộc. Dấu dương có lợi cho D. Chỉ dùng nhóm có thêm mốc làm phân tích phụ.
- Phân biệt thời lượng âm thanh đã phát với thời gian thao tác. Nghe lặp không tăng độ dài phần âm thanh khác nhau. Đây là phân tích sau khi đo, không cưỡng chế dừng đúng 30 giây. Tỷ lệ khớp đáp án cuối đo tại lúc nộp, không tại giây 30.
- Lượt nộp không mốc có 0 sự kiện tìm đúng nếu có đáp án mốc. Giữ trong thống kê thời gian, không tính độ chính xác trên mốc không tồn tại. Thời gian tới mốc đúng đầu tiên chỉ có nghĩa cùng với số lượt tìm thấy.
- Khoảng 95% dùng bootstrap phân vị, 2.000 lần, seed 1203, lấy mẫu lại theo cuộc giữ nguyên cặp. Từ 5 cuộc mới hiển thị. Đây là ngưỡng hiển thị. Mẫu nhỏ, người duyệt lặp hoặc các cuộc cùng khách có thể khiến khoảng quá hẹp. Không dùng nhiều mức nghe để chọn riêng mức có lợi. Kiểm tra kết quả theo người duyệt trước khi suy rộng.
- Lọc cases.csv theo heard_budget chính. Xem riêng critical_lost, critical_gained, critical_missed_both và các lượt không mốc. Không gán nguyên nhân sai cho mô hình chỉ từ một ví dụ. Nếu D có thêm mốc nhưng không tìm đúng hơn, kết luận chưa thấy lợi ích trong mẫu. Nếu có lợi về thời gian nhưng bỏ sót thêm cam kết quan trọng, trình bày cả hai.

## 5. Đo GPU trên FTISU

Đo trong khung giờ và trên GPU được phân bổ. Công cụ nạp mô hình riêng, có thể cạnh tranh VRAM với web. Dùng môi trường Python và biến cấu hình inference đã xác minh theo [hướng dẫn worker](operations.md). Không tự lấy cấu hình từ dịch vụ đang chạy, không gửi khóa. Không chạy nếu chưa có tài nguyên trống. Các lệnh dưới giả định tệp WAV trong ~/qa-audio, cùng quy ước kênh nhân viên bên trái. Đổi agent-channel sang 1 nếu bên phải. Với mono, ghi nhận cấu hình tách vai.

~~~bash
cd ~/isemotalk-main/inference
nvidia-smi
python3 -m app.benchmark --require-cuda --audio "$HOME"/qa-audio/*.wav --agent-channel 0 --repeats 3 --timeout 900 --out ~/gpu01
python3 -m app.benchmark --require-cuda --reverse --audio "$HOME"/qa-audio/*.wav --agent-channel 0 --repeats 3 --timeout 900 --out ~/gpu02
~~~

Chạy từng lệnh, kiểm tra tài nguyên trước lần đảo thứ tự. Mỗi lượt đo ASR, dùng chung encoder, mã hóa lại. Giữ nguyên input_sha256, bundle_sha256, thiết bị, cấu hình và số lần lặp. Kiểm tra same_outputs trước khi diễn giải tỷ lệ giảm thời gian. Chỉ so quyết định và nhãn, chưa so mọi xác suất. Ghi nhận tình trạng tải máy. Thử với 5–100 tệp riêng biệt để có khoảng 95% theo bản ghi, giữ toàn bộ các lần lặp trong cùng mẫu. Không dùng bản sao byte của cùng tệp.

Trong PowerShell, tải hai báo cáo về riêng.

~~~powershell
scp emotalk@ftisu:gpu01/benchmark.json .\qa01\gpu01.json
scp emotalk@ftisu:gpu02/benchmark.json .\qa01\gpu02.json
~~~

Mở lần lượt trong **Chi phí xử lý**. Ghi P50, P95, RTF, bộ nhớ cấp phát và bộ nhớ PyTorch giữ lại. Nhập đơn giá máy thực tế nếu có, nếu không thì để trống. Chi phí tính theo thời gian máy xử lý, không bao gồm người duyệt. Lưu measurements.csv trên máy để đối chiếu. Đảo thứ tự là kiểm tra độ ổn định, không tăng số cuộc độc lập. Chỉ chạy GPU khi cần đo worker, A/B/C/D tái sử dụng kết quả đã lưu.
