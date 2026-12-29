# Sử dụng Studio

Xem [quy trình FTISU v3](qa-ftisu.md) để lập lịch, đối chiếu đáp án, đọc kết quả và đo GPU.

## Xem thử không cần tài khoản

Mở `/intro` hoặc chọn **Xem hướng dẫn** trong Studio. Trang `/` vẫn đưa người đã đăng nhập đến hàng đợi. Bản hướng dẫn dùng một cuộc gọi hư cấu, không tải bản ghi, truy vấn danh sách cuộc gọi hay khởi động worker.

1. Bấm **Xem diễn biến** để xem bốn lượt thoại không tiếng. Chọn mốc để dừng và đọc. Có thể đóng bằng Escape. Khi thiết bị yêu cầu giảm chuyển động, phần này chờ người xem bấm phát.
2. Chọn **Thử thẩm định** để đọc vai nói. Qua bước **Gợi ý** và đổi phương pháp tại 00:24. Sự thay đổi trong giọng khách là giả định.
3. Chọn kết luận trên phiếu mẫu dựa vào lời hẹn ở 00:32. Lựa chọn này chỉ tồn tại trên trang.
4. Tại `/intro#measure`, đặt 10 giây rồi 17 giây. Với 10 giây, C dành bốn giây cuối cho khoảng 00:31–00:35 còn D dành cho 00:23–00:27. Với 17 giây, D có thể bao gồm cả hai đoạn. Đây là phân bổ gợi ý theo thứ tự thời gian, chưa đo hành vi của người thật.

## Làm việc trong Studio

- **Hàng đợi QA** tách ưu tiên nghe, rà nhãn AI và việc sau QA. Chọn tiêu đề để mở cuộc gọi. Hai bộ lọc ABSTAIN và bất đồng vẫn cho xem cả lượt đã duyệt.
- **Thẩm định cuộc gọi** cho phép chọn từng câu, sửa lời, đổi vai hoặc giữ “Chưa gán vai”. Lưu nháp sau khi thay đổi lời hoặc vai. Kiểm tra lại phiếu cũ và chốt lại kết luận. Mô hình không chạy lại khi sửa chữ.
- **Nghe đối chiếu** gợi ý theo từ khóa khách hàng, diễn biến cảm xúc và cờ của người duyệt. Các đoạn sát nhau được gộp sau khi cộng một giây ngữ cảnh mỗi bên. Bấm mốc để nghe. Chú ý phủ định, chồng tiếng và lỗi ASR. Tổng giây gợi ý chỉ mô tả phạm vi trích đoạn.
- **Phiếu QA** ghi vấn đề, cách nhân viên xử lý, kết quả ở cuối cuộc và một lượt làm căn cứ. Chọn lời thoại bên trái rồi bấm Dẫn lượt. Bốn tiêu chí v1 là khung mẫu cho cuộc gọi hỗ trợ. Cần thống nhất với người phụ trách trước khi lấy làm chuẩn chính thức. Mục chưa đạt phải có dẫn chứng riêng và lý do.
- **Kết luận** tách quy trình nhân viên và cảm xúc khách hàng. Thiếu vai thì chọn chưa đủ căn cứ cho chiều tương ứng và ghi giới hạn. Kết luận vi phạm đòi cờ tại dẫn chứng của mục chưa đạt. Rủi ro leo thang đòi cờ ở lượt của khách. ABSTAIN còn chờ không cản chốt nghiệp vụ. Có thể ghi gợi ý hướng dẫn nhân viên và việc cần theo dõi. Người phụ trách là ghi chú nội bộ. Hệ thống không tự gọi, gửi thông báo hoặc cấp quyền.
- **Kiểm tra AI** cho phép đối chiếu hai nguồn, gán nhãn, dùng Alt+N để đến lượt tiếp theo và Alt+1…4 cho trung tính, vui, buồn, giận. Cần lưu thay đổi. Chỉ sửa nhãn AI hoặc cập nhật theo dõi sẽ giữ kết luận phiếu đã chốt. Khi đổi lời, vai hoặc nội dung phiếu, lưu nháp để mở lại.
- **Lịch sử** lưu các phiên bản trong nhật ký trước và sau. **Xuất báo cáo** cho phép chọn phiếu rút gọn theo đúng phiên bản đã chốt. Phiếu rút gọn bỏ tên, ghi chú, lời thoại và audio, vẫn có mã cuộc gọi và mốc thời gian. Các tệp bằng chứng, CSV và feedback chứa thông tin khác. Kiểm tra quyền trước khi chia sẻ.
- **Phân tích** thống kê từng tiêu chí, kết quả cuộc gọi và số cuộc cũ đã chốt chưa có phiếu. Nếu cần số liệu thực, chọn đúng nguồn. Dữ liệu mô phỏng hoặc nhập ngoài phải báo cáo riêng.

## Quy tắc đang dùng

Điểm 0–85 chỉ xếp ưu tiên nghe. Tỷ lệ tiêu cực của khách góp tối đa 40 điểm khi đạt 50% thời lượng có nhãn dùng được. Mỗi lần cảm xúc chuyển xấu góp 10 điểm, tối đa 20. Chuỗi tiêu cực kéo dài góp 25. Ngưỡng trung bình 25 và cao 50 là quy ước. Các trọng số và ngưỡng thử nghiệm cần được kiểm tra trên dữ liệu độc lập. Điểm này không phải xác suất vi phạm.

- Gộp các khoảng chồng nhau. Một chuỗi cần ít nhất 20 giây lời khách tiêu cực, đứt khi cách nhau trên ba giây hoặc gặp lượt khách không có nhãn tiêu cực hợp lệ. Số lượt riêng lẻ không còn làm tăng điểm chuỗi. Thay đổi nhãn hoặc phân vai vẫn có thể đổi điểm.
- Độ phủ là thời lượng có nhãn dùng được chia tổng thời lượng đã gán vai khách. Tạm ngừng xếp điểm nếu thiếu vai khách hoặc độ phủ dưới 50%. Tỷ lệ tiêu cực vẫn mô tả riêng phần có nhãn. ABSTAIN không được tự xem là bình thường. Trong Phân tích, thống kê số lượt và thời lượng có mẫu số khác nhau.
- Khi nâng cấp, bản ghi sẵn sàng chưa có cột thời lượng mới sẽ được tính lại một lần trong giao dịch SQLite, giữ nguyên thời điểm sửa, phiên bản và phiếu QA. Sao lưu trước khi nâng cấp. Không trộn hai phiên bản tính điểm khi làm thí nghiệm.

## Thử nghiệm QA trên web

Mục tiêu là kiểm tra giá trị bổ sung của gợi ý cảm xúc cho người duyệt. Đây là bốn cách trình bày cùng một lần xử lý. Muốn so chi phí chạy ASR với toàn bộ mô hình cần đo riêng worker trên phần cứng thật.

| Nhóm | Thông tin cung cấp |
| --- | --- |
| A | Ghi âm |
| B | A cùng lời thoại và vai gốc |
| C | B cùng gợi ý từ khóa và cam kết |
| D | C cùng gợi ý chuyển xấu và tiêu cực kéo dài |

D − C đo tác động tăng thêm của gợi ý cảm xúc. D − A gộp nhiều thay đổi. A và B không có đoạn tự động. C và D có cùng cách sắp theo thời gian, đệm một giây hai bên và gộp khoảng giao nhau. Khi trùng lượt, ưu tiên lý do từ khóa. Không dùng nhãn, lời sửa, cờ hay nhận xét của QA. Giao diện mới dùng v=3. Với lượt chưa rõ vai, C và D đều tìm từ khóa trung tính, giữ nguyên vai chưa xác định. Chỉ D bổ sung gợi ý cảm xúc trên lượt khách đã gán vai. API v=2 vẫn dùng quy tắc cũ. Tách riêng các đợt v2 và v3. Đọc tệp v1 trong thư mục riêng bằng CLI, C lúc đó bao gồm cả cảm xúc.

### Chuẩn bị

1. Chọn bản ghi được phép xử lý. Giữ nguyên tệp, phiên bản ứng dụng và cấu hình mô hình trong đợt đo. Dùng cả cuộc bình thường, ca chỉ có tín hiệu văn bản, ca không có từ khóa và ca khó phân vai. Tách dữ liệu đóng vai khỏi dữ liệu nghiệp vụ bằng các thư mục thử nghiệm riêng. Nguồn real chỉ xác nhận đường chạy mô hình thật.
2. Trước khi xem gợi ý, hai người độc lập xác định bảy đáp án và các khoảng bằng chứng cho cùng nhiệm vụ. Hòa giải khác biệt và khóa đáp án. Thống nhất trước ngân sách chính, ví dụ 30 giây trên mỗi cuộc. Dùng các ngưỡng còn lại để khảo sát. Chốt tiêu chí và ngưỡng xếp hạng trên tập riêng.
3. Lưu một mã cuộc gọi mỗi dòng vào calls.txt và tạo lịch cho ít nhất bốn mã người duyệt. Giữ seed và lịch để tái lập. Mỗi cuộc có bốn người riêng biệt. Mỗi người luân phiên điều kiện và nhận thứ tự làm đã xáo trộn. Chỉ giao các dòng của chính họ.

~~~bash
python3 -I scripts/study_schedule.py calls.txt R01 R02 R03 R04 --seed 1203 > plan.csv
~~~

### Thu thập

- Mở **Thử nghiệm QA** tại `/study`, nhập mã và chọn điều kiện theo lịch. Sau khi tải ghi âm, bấm bắt đầu. Không mở Studio, kết quả hay bản đối chiếu trước khi hoàn tất. Việc phân công được kiểm tra sau khi thu, ứng dụng không khóa đường dẫn hoặc làm mù người tham gia.
- Nghe rồi đánh dấu từng đoạn có căn cứ. Ở v3, nếu không có mốc nào hãy chọn lý do. Lượt này vẫn vào mẫu, tính là không tìm thấy sự kiện nào khi có mốc chuẩn và không tính vào độ chính xác trên mốc đã đặt. Chỉ mốc thuộc vùng đã phát mới hợp lệ. Mốc cuối là bằng chứng chính. Thời gian thao tác gồm dừng, đổi tab và chờ phát. Ngân sách nghe dùng hợp các khoảng ghi âm đã phát, nghe lại không cộng thêm. Giá trị này không đo sự chú ý.
- Hoàn thành bảy mục, tải từng trial-*.json vào thư mục trials. Tệp có mã người, mã cuộc, dấu nhận dạng đầu vào, lịch sử mốc và đáp án nhưng không chứa transcript hay audio. Dấu nhận dạng kiểm tra phiên bản giao thức, mã cuộc, nguồn, thời lượng, lượt, lời, vai và dự đoán gốc. Không so byte audio hoặc chống sửa tay. Không commit tệp đo, đáp án, lịch hoặc bản ghi.

### Chấm bằng chứng

Sao chép scripts/gold-template.csv thành gold.csv. Các trường open, need, solution, closing nhận pass, miss, na hoặc unclear. Trường op nhận compliant, minor_issue, violation hoặc inconclusive. Trường emo nhận confirmed_calm, customer_frustrated, escalated_risk hoặc inconclusive. Trường outcome nhận resolved, pending, unresolved hoặc unclear.

Cột evidence dùng giây, gồm điểm đầu và loại điểm cuối. Trong ví dụ hư cấu dưới đây, 4–8 hoặc 12–16 đều chứng minh cùng sự kiện, còn 32–36 là sự kiện thứ hai. Khoảng thuộc hai sự kiện khác nhau không được chồng nhau. Bỏ trống khi chưa có đáp án thời gian.

~~~csv
callId,open,need,solution,closing,op,emo,outcome,evidence,critical_events
DEMO-0001,pass,pass,pass,pass,compliant,inconclusive,pending,4-8|12-16;32-36,2
~~~

Cột tùy chọn `critical_events` liệt kê số thứ tự sự kiện quan trọng đã xác định trước khi xem kết quả. Đánh số từ 1 theo các nhóm cách nhau bằng dấu chấm phẩy. Trong ví dụ trên, giá trị `2` chỉ sự kiện ở giây 32–36. Nếu cả hai đều quan trọng, điền `1;2`. Để trống nếu chưa có tiêu chí. CSV cũ vẫn dùng được.

~~~bash
python3 -I scripts/study_summary.py ./trials --schedule plan.csv --gold gold.csv > summary.json
~~~

- Có thể bỏ --schedule khi chạy thử. Khi có lịch, chương trình từ chối sai nhóm, trùng, thiếu hoặc thừa lượt. Chặn trộn phiên bản và khác đầu vào cho cùng mã. Chỉ ghép cuộc đủ bốn nhóm, mỗi nhóm một người. Nếu thiếu --gold chỉ đo thời gian. Không có khoảng chuẩn thì các chỉ số cần bằng chứng để trống.
- Mở **So sánh phương pháp** tại `/compare` sau khi đo. Màn C/D dùng hai kết quả gốc của một cuộc, không chạy GPU. Vạch trắng mô phỏng phần đoạn đã phân bổ theo ngân sách. Số lượt đề xuất không phải số sự kiện được tìm đúng. Mục **Báo cáo A/B/C/D** đọc summary.json cục bộ trên trình duyệt.
- Tỷ lệ tìm được trong ngân sách là số sự kiện chuẩn có ít nhất một mốc đúng trước hoặc tại mức nghe cho phép chia số sự kiện chuẩn của cuộc, rồi lấy trung bình theo cuộc. Mỗi sự kiện chỉ tính một lần. Đây là phân tích sau đo, không cưỡng chế dừng. Tỷ lệ mốc đúng xét mọi lần đánh dấu. Đúng mốc cuối là chỉ số riêng. Báo cáo thời gian đến mốc đúng đầu tiên cùng số lượt tìm được, vì trung vị này chỉ tính các lượt thành công.
- Đọc chênh lệch D − C cùng tỷ lệ mốc đúng, số ca được và mất, số vi phạm bỏ sót và trung vị chênh lệch thời gian từng cuộc. Khi D chậm hơn hoặc bỏ sót nhiều hơn, giữ nguyên kết quả. Thử nghiệm mô phỏng chỉ xác minh luồng, không chứng minh hiệu quả thực tế.
- Ở từng mức 5, 10, 15, 30, 60, 120 hoặc 300 giây, báo cáo đếm số sự kiện cả C và D tìm ra, chỉ D tìm ra, chỉ C tìm ra và cả hai bỏ sót. Mẫu số ở đây là số sự kiện, khác với phép tính trung bình theo cuộc. Mỗi nhóm có thêm số sự kiện quan trọng bị bỏ sót khi có đáp án quan trọng. Hai nhóm có cùng tỷ lệ tìm được vẫn có thể bỏ sót hai sự kiện khác nhau.
- Mức giảm thời gian theo cặp là trung vị của `100 × (1 − thời gian D / thời gian C)` trên tất cả cuộc đủ bốn điều kiện. Số âm nghĩa là D tốn thêm thời gian. Đọc kèm chênh lệch tính bằng giây và tỷ lệ bỏ sót. Tệp được kiểm tra cấu trúc khi mở, người tổ chức vẫn phải bảo quản dữ liệu gốc và đối chiếu lịch.
- Mục **Chi phí xử lý** đọc báo cáo benchmark riêng trên cùng trang. Xem [hướng dẫn đo worker và giám sát](operations.md).

### Kiểm tra trường hợp kết quả trung bình che mất sai sót

Mục **Thêm cảm xúc có làm mất bằng chứng?** dùng `paired_calls_at_heard_seconds` trong báo cáo mới. Ở từng mức nghe, một cuộc đủ bốn lượt và có đáp án thời gian được xếp một lần theo số sự kiện đúng mà D tìm được so với C. Bằng số lượng vẫn có thể khác sự kiện. Nếu một cuộc vừa mất một sự kiện quan trọng vừa tìm thêm một sự kiện quan trọng khác, cả hai chiều đều được ghi nhận. Khi thiếu nhãn quan trọng, giao diện báo chưa đủ căn cứ. Có thể tạo lại thống kê theo cặp từ các lượt v2 gốc. Để đo tỷ lệ D bổ sung gợi ý và lượt không có mốc cần thu lượt mới bằng v3.

Ví dụ kiểm tra bằng dữ liệu giả định, sự kiện 1 và 2 quan trọng. C tìm sự kiện 1, D tìm sự kiện 2 và 4. D tìm nhiều hơn nhưng mất sự kiện 1, dù tổng số sự kiện quan trọng tìm được vẫn bằng nhau. Xem thêm tỷ lệ khớp đáp án về quy trình, cảm xúc và kết quả cuối cuộc. Các tỷ lệ này dùng phiếu đã nộp có đáp án, kể cả khi chưa có mốc thời gian chuẩn. Không suy ra quan hệ nhân quả từ một cuộc hoặc một nhóm người duyệt.

## Hạn mức và vận hành

Các giới hạn mới ở Express đều tắt khi biến môi trường vắng mặt hoặc bằng 0. Nếu cần thử trên bản riêng, cấu hình số nguyên dương theo mức được phân bổ.

- ISEMO_AUDIO_MINUTES_24H giới hạn tổng phút bản ghi đưa đi xử lý theo ID tài khoản trong cửa sổ 24 giờ. Đo tại máy web bằng FFprobe và FFmpeg trước khi gửi đi, làm tròn lên giây. Mỗi lần nhận việc, kể cả thử lại, được tính một lần, kể cả khi xử lý thất bại. Xóa cuộc gọi không hoàn lại phút. Nhập kết quả có sẵn không tiêu ngân sách inference. Tài khoản dùng chung tiêu cùng hạn mức.
- ISEMO_MAX_ACTIVE_JOBS giới hạn số việc đang chờ và đang xử lý trong cùng DB, gồm tải lên, nhập và thử lại. Vượt giới hạn trả HTTP 429. Hai giới hạn trên không kiểm soát VRAM, thời gian sống của tiến trình GPU hoặc người gọi trực tiếp tới dịch vụ Python. Chế độ cô lập worker được cấu hình riêng.

## Đọc chỉ số AI

- Phạm vi tự nhận nhãn bằng số lượt AUTO_ACCEPT chia số lượt có quyết định AUTO_ACCEPT hoặc ABSTAIN. Các bản cũ thiếu quyết định được đếm riêng.
- Tỷ lệ khác nhãn QA trên các lượt tự nhận chỉ xét những lượt có nhãn do QA đối chiếu và giữ nguyên lời thoại. Tử số là số nhãn khác dự đoán gốc. Nếu mẫu số bằng 0, chỉ số chưa xác định. Việc QA chủ động chọn mẫu có thể làm thay đổi tỷ lệ này.
- Cờ xung đột là thông tin bổ sung. Giữ cờ do worker trả về. Khi thiếu cờ và có JSD, chỉ bật khi JSD lớn hơn 0,25. Cột thống kê JSD tính trực tiếp trên các lượt có giá trị JSD.

## Tùy chọn cô lập tác vụ suy luận trên Linux

Web lưu mã tác vụ vào nhật ký bước xử lý trước khi gửi multipart. Nếu web khởi động lại giữa chừng, mã này được giữ. Lỗi 502, 503 hoặc 504 khi phân tích không làm web tự gửi lại âm thanh. Lần bấm **Thử lại** trên tác vụ lỗi tạo mã mới và tính vào ngân sách mới. Model đã trả kết quả nhưng web làm mất phản hồi có thể cần xử lý lại thủ công.

Chế độ cô lập mặc định tắt. Để kiểm tra với một bản worker riêng, có thể dùng cấu hình dưới đây. Khóa API vẫn phải được cấp theo cấu hình dịch vụ. Không dùng chung thư mục kiểm thử và thư mục vận hành.

~~~bash
export ISEMO_ALLOW_PATH_ENDPOINTS=0
export ISEMO_WORKER_TIMEOUT_SEC=120
export ISEMO_WORKER_JOB_DIR="$HOME/.local/state/isemotalk/worker-demo"
~~~

- Worker chỉ nhận tác vụ có X-Job-ID hợp lệ. Những tiến trình dùng cùng thư mục riêng trên cùng ổ cục bộ chia sẻ một khóa. Tác vụ trùng trả 409, worker bận trả 429. Lỗi quá hạn trả 504 sau khi tiến trình con bị dừng và thu hồi. Không tự khởi động lại cùng mã.
- Thời hạn 1–179 giây bao gồm nạp mô hình trong tiến trình con, loại trừ thời gian tải tệp. Web đợi tối đa 180 giây cho toàn yêu cầu. Dành khoảng trống cho truyền dữ liệu. Chế độ này khởi động lại mô hình cho từng việc, cần đo chi phí khởi động lạnh và thử đúng máy trước khi bật với GPU.
- Thư mục phải thuộc tài khoản chạy worker, quyền 0700. SQLite jobs.sqlite chỉ ghi mã, trạng thái, giờ bắt đầu và thời gian đã chạy. Giữ sổ mã nếu cần ngăn phát lại qua lần khởi động sau. Không dùng NFS để chia sẻ khóa.
- Khóa chỉ giới hạn các tiến trình cùng tuân thủ cấu hình. Nó không áp hạn mức VRAM toàn máy, kiểm soát ứng dụng khác hoặc áp đặt giới hạn giữa nhiều máy. Không thay đổi thiết lập của máy dùng chung khi thử mã.

### Cập nhật web trên FTISU

Chỉ dùng trên máy Linux x64 đang phục vụ web qua systemd người dùng ở cổng 18301 với worker riêng ở 18801. Từ bản clone sạch của main, chạy khi các yêu cầu đã xong và không có người đang tải tệp hay sửa phiếu.

~~~bash
git pull --ff-only origin main && python3 -u scripts/release_web.py deploy
~~~

Mỗi lần chạy tạo một thư mục mã riêng. Công cụ dùng Node 24.24.0 riêng đã kiểm tra SHA-256 khi tải, tái sử dụng cấu hình riêng hiện hành và tự kiểm tra bằng bản sao SQLite trên loopback. Cần đủ dung lượng cho bản sao ghi âm, DB và bản build. Nếu chưa cấu hình hạn mức, web dùng 180 phút mỗi tài khoản trong 24 giờ và 3 việc đang chờ hoặc xử lý trên hệ thống. Có thể đặt ISEMO_AUDIO_MINUTES_24H và ISEMO_MAX_ACTIVE_JOBS trong prod.env. Worker GPU và tunnel giữ nguyên.

Web gián đoạn ngắn lúc chụp bản sao cuối và đổi service. Nếu kiểm tra tại máy thất bại sau khi dừng web, công cụ khởi động lại phiên bản trước. Nếu chỉ kiểm tra công khai thất bại, kiểm tra tunnel và cache trước khi quyết định quay lại. Khi cần quay lại bản web cũ, chạy lệnh dưới đây lúc hàng đợi đã trống.

~~~bash
python3 scripts/release_web.py rollback
~~~

Rollback đổi lại service web, giữ DB hiện hành cùng các phiếu mới. Không tự chép bản sao cũ đè lên DB. Đối chiếu dữ liệu và phiên bản schema trước khi khôi phục DB thủ công. Giữ kín thư mục ~/.local/share/isemotalk-web chứa bản sao lưu và các bản phát hành. Chủ máy tự quản lý thời hạn giữ các bản sao.
