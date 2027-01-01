# Thử nghiệm OneVoice, nhận diện cảm xúc và hỗ trợ trực tiếp

Đặt trước câu hỏi, cách chọn mẫu và cách đọc kết quả. Lưu mã phiên bản web, mã mô hình, phiên bản worker, thiết bị và cấu hình đã ẩn bí mật. Giữ nguyên mô hình, bộ hiệu chỉnh và quy tắc gợi ý trong một đợt. Tám cuộc đầu chỉ dùng kiểm tra quy trình.

| Câu hỏi phản biện | So sánh | Điều kiện để kết luận |
|---|---|---|
| Nếu chỉ nghe được 20% số cuộc, nên nghe cuộc nào? | Ngẫu nhiên, C, D, D ưu tiên thêm bất đồng khi đồng hạng | Đo số cuộc cần chú ý tìm được ở cùng số suất. Đây là phép đo tự động trên nhãn kịch bản. |
| Nhánh âm thanh có đóng góp? | Âm thanh, lời thoại và kết hợp trên cùng đoạn đã gán nhãn | Báo UAR, Macro-F1, số đoạn chấm được và số lỗi từng nhánh. Cần đủ bốn lớp. |
| AI từ chối có giúp giảm sai? | Dự đoán bắt buộc, ngưỡng xác suất và quyết định tự chốt gốc | Công bố cả tỷ lệ sai và độ phủ. Không tự chốt đoạn nào thì tỷ lệ sai chưa xác định. |
| QA có tìm đúng bằng chứng nhanh hơn? | Người duyệt độc lập nhận A, B, C hoặc D | Dùng đáp án riêng, so các cuộc ghép cặp D với C, công bố cả sự kiện quan trọng bị bỏ sót. |
| Gợi ý đến kịp không? | Phát lại 1×, micro đơn và hai trình duyệt | Đo P50/P95, đoạn không có kết quả, tỷ lệ phản hồi và số gợi ý quá muộn. Tách từng chế độ. |

## 1. Kiểm tra FTISU

Sau khi PR đã vào main, chạy dưới tài khoản emotalk. Không khởi động worker thứ hai.

~~~bash
cd ~/isemotalk-main && git switch main && git pull --ff-only origin main && python3 -u scripts/release_web.py deploy
bash scripts/lab_ftisu.sh --inspect
~~~

Nếu web nội bộ đã qua nhưng chưa xác nhận tên miền, kiểm tra bằng `python3 -u scripts/release_web.py verify`. Chỉ tiếp tục khi bản chạy đúng. Muốn hoàn tác web dùng `python3 scripts/release_web.py rollback`.

`--inspect` đọc metadata, kiểm tra đường dẫn, lấy mẫu và xác minh các WAV trong mẫu nằm ở kho dùng chung. Không đọc khóa, không gửi yêu cầu suy luận. `available` dự kiến là 1200 ở snapshot có tiền tố efda4f27a33e. `selected` mặc định là 8. `groups` đếm giọng khách trong mẫu. `withRoleGuide` đếm cuộc đọc được ít nhất một vai khách từ turns_json. Nếu bằng 0, bỏ phần thử ghép vai. `attention` là số cuộc có nhãn cần chú ý. `requests` là số yêu cầu toàn đợt trước khi trừ phần đã lưu. Nếu lỗi CSV, chỉ chia sẻ thông báo và tên cột.

Một số máy lưu WAV qua hai liên kết. Liên kết trong snapshot trỏ tới `blobs/<SHA-256>` của OneVoice, rồi blob trỏ tới kho dùng chung. `verifiedExternal` đếm các WAV đã chọn có nội dung khớp SHA-256 ở liên kết đầu. Với tám WAV lưu theo cách này, giá trị dự kiến là 8. Với cache cục bộ thông thường, giá trị 0 là hợp lệ. CLI giới hạn mỗi WAV ngoài cache ở 64 MiB, kiểm tra lại nội dung trước khi giải mã và dừng nếu sai mã. Nếu gặp `SHA-256 mismatch`, kiểm tra lại snapshot từ nguồn tin cậy. Không đổi tên blob để ép khớp. Chỉ dùng cache do người vận hành tin cậy quản lý. Cơ chế này không áp dụng cho bộ `gold-clips.csv`.

~~~bash
python3 - <<'PY'
import csv
from pathlib import Path
root = Path.home()/'.cache/huggingface/hub/datasets--nhatminh--OneVoice/snapshots'
for f in root.glob('efda4f27a33e*/metadata.csv'):
    with f.open(encoding='utf-8-sig', newline='') as stream:
        print(next(csv.reader(stream)))
PY
~~~

## 2. Chạy thử rồi mới mở rộng

Chọn lúc worker rảnh. Tạm dừng thao tác tải cuộc và phiên trực tiếp trong lúc đo. Chạy từng lệnh riêng trên FTISU, đánh giá kết quả trước khi tăng số cuộc.

~~~bash
cd ~/isemotalk-main
bash scripts/lab_ftisu.sh --n 8 --kit --out "$HOME/ov-pilot01"
~~~

Tải về bằng PowerShell trên máy của người điều phối. Thay ftisu bằng bí danh SSH đang dùng nếu cần.

~~~powershell
New-Item -ItemType Directory -Force .\ov-pilot01 | Out-Null
scp emotalk@ftisu:ov-pilot01/evaluation.json .\ov-pilot01\
scp -r emotalk@ftisu:ov-pilot01/pilot .\ov-pilot01\
~~~

Mở [So sánh phương pháp](https://isemotalk.app/compare), chọn **Độ bền & độ phủ** rồi chọn evaluation.json. Trình duyệt đọc tệp tại chỗ. Tệp tổng hợp có tên thiết bị, bộ chuyển đổi mô hình và dấu vân tay dữ liệu. Kiểm tra trước khi chia sẻ. Giữ riêng các tệp còn lại, nhất là WAV, lịch và từng kết quả trung gian.

### Tách pilot và dev trước khi đánh giá

Bản pilot cũ lưu `pilot-ids.txt`. Các đợt mới có thêm `selected-ids.txt` ngay cả khi không tạo lịch. Giữ hai loại tệp này trong thư mục riêng. Dùng một cờ `--exclude-ids` cho mỗi danh sách đã xem. Có thể lặp cờ nếu nhiều đợt dev dùng chung một số ID. Mỗi dòng là một ID dạng `OV-` và 16 ký tự hex thường.

Ví dụ dưới đây chỉ kiểm tra trên CPU, chưa gửi yêu cầu suy luận. Thay đường dẫn thứ hai bằng danh sách dev thực tế. Nếu chỉ có pilot, bỏ cờ thứ hai. Chỉ dùng để kiểm tra trước khi đánh giá. Chưa chạy test chính thức khi chưa khóa giao thức và tách worker.

~~~bash
bash scripts/lab_ftisu.sh --inspect --n 200 \
  --exclude-ids "$HOME/ov-pilot01/pilot-ids.txt" \
  --exclude-ids "$HOME/ov-dev02/selected-ids.txt"
~~~

- Mọi lượt OneVoice trên 8 cuộc phải loại đủ tám ID pilot gốc (seed 1203), kể cả khi đổi seed. Chạy tối đa 8 cuộc không kèm danh sách chỉ dùng cho pilot. Mỗi đợt dev phát sinh phải được đưa vào danh sách loại trừ của test. Đừng suy ra tính độc lập chỉ từ số lượng.
- Khi có danh sách, cả kiểm tra và chạy thật đối chiếu ID lẫn SHA-256 của PCM mono 16 kHz sau giải mã trước khi gọi worker. Đối chiếu `isolation.excluded`, `idOverlap = 0`, `pcmOverlap = 0`, `excludedHash` và `selectionHash`. Tệp tổng hợp chỉ chứa số và mã băm. Dừng khi tệp rỗng, sai mã, thiếu mẫu, có PCM trùng hoặc danh sách thay đổi khi chạy tiếp.
- Không tự phát hiện được một cuộc đã xem nhưng chưa khai báo ngoài pilot gốc, câu thoại được tổng hợp lại hoặc người nói trùng. Ghi rõ OneVoice có năm giọng khách. Không dùng đáp án kịch bản làm nhãn cảm xúc.
- Nếu cần đo nhiễu trên chính tám cuộc đã xem, chạy riêng `bash scripts/lab_ftisu.sh --n 8 --stress --out "$HOME/ov-stress01"`. Đợt này dùng GPU và có tối đa 56 yêu cầu, chỉ là pilot.

- CLI dùng FFmpeg, Node của bản đang chạy và worker có sẵn trên loopback. Mỗi lần gửi một yêu cầu. Có khóa chống chạy trùng CLI. Không mở API lô trên web, không ghi vào DB nghiệp vụ. CLI của người vận hành tách khỏi hạn mức tải web, vẫn dùng chung GPU.
- Cần worker thật với trạng thái SER đã xác minh. Giữ khóa tại máy chủ. Lỗi xác thực, giao thức hay kết nối sẽ dừng đợt. Phản hồi HTTP 400 có mã bad_audio (ví dụ không tìm thấy tiếng nói) được tính lỗi. Ba lỗi như vậy liên tiếp sẽ dừng. Đợt tạo lịch cần đủ bản ghi phân tích thành công.
- Dùng lại đúng lệnh để tiếp tục phần chưa lưu. Đầu vào, mã bản web, thông tin worker hoặc tham số khác thì chọn thư mục mới. Đây là bộ nhớ đệm riêng, chỉ dùng thư mục tin cậy. Nếu tiến trình bị buộc dừng, kiểm tra các tệp tạm chunk-*.wav trong thư mục đợt. Không xuất bản thư mục này.
- Cùng bản ghi được chuyển mono PCM 16 kHz rồi thử bản sạch, lọc dải thoại và lấy mẫu 8 kHz, nhiễu Gaussian 20/10/5 dB, giảm 12 dB và MP3 32 kb/s. Xoay thứ tự điều kiện theo cuộc. Các mức nhiễu dùng cùng chuỗi nhiễu, tính công suất toàn tệp, co đồng thời hai thành phần để tránh cắt đỉnh. Đo thời gian yêu cầu tính cả hàng đợi worker, không tính chuyển mã. RTF bằng tổng thời gian yêu cầu thành công chia cho tổng thời lượng tương ứng. Lần đầu có thể gồm nạp mô hình. Nếu worker dùng tiến trình cô lập cho mỗi yêu cầu (worker_timeout_sec được bật), chi phí khởi động có thể lặp lại trên mỗi đoạn. Đo thử trước khi dùng trực tiếp, giữ nguyên giới hạn vận hành.

### OneVoice đo được gì?

Nguồn [nhatminh/OneVoice](https://huggingface.co/datasets/nhatminh/OneVoice) (CC BY-NC-SA 4.0) gồm hội thoại tiếng Việt tổng hợp, 60 giọng nhân viên và 5 giọng khách. Dùng cho thử nghiệm, giữ thông tin tác giả và nguồn khi chia sẻ theo điều kiện của bộ dữ liệu. Tệp pilot được chuẩn hóa về WAV mono 16 kHz và đổi tên theo mã. Không diễn giải là khách hàng thật.

- C dùng dấu hiệu trong lời thoại ASR. D thêm mốc diễn biến cảm xúc theo logic Studio trên lượt khách đủ điều kiện. Cả hai giữ từ khóa trung tính về vai khi chưa rõ người nói. Một cuộc được cảnh báo nếu có ít nhất một mốc. Cuộc lỗi vẫn ở mẫu số và không có cảnh báo. So với needs_attention ở cấp cuộc. Số cuộc chỉ D cảnh báo không đếm các cuộc vốn đã được C đánh dấu. Chênh lệch accuracy bằng (đúng thêm trừ báo nhầm thêm) chia số cuộc. Khoảng mô tả lấy mẫu lại 2.000 lần theo nhóm giọng khách khi có đủ 5 nhóm. Có rất ít nhóm và các cuộc có thể chung kịch bản hoặc giọng nhân viên.
- Ngân sách bằng ceil(0,2 × số cuộc). C hoặc D xếp nhóm có cảnh báo lên trước. Quy tắc thứ tư giữ thứ tự nhóm D rồi ưu tiên cuộc có lượt vừa ABSTAIN vừa bất đồng trong từng nhóm. Trong nhóm đồng hạng, số tìm đúng kỳ vọng bằng số suất lấy từ nhóm nhân tỷ lệ dương của nhóm. Không dùng nhãn để xếp hạng. Cùng thứ hạng cho mọi cuộc sẽ bằng chọn ngẫu nhiên. Đây là chi phí theo số cuộc, chưa đo phút nghe.
- Mặc định dùng vai worker trả về. Nhánh phụ ghép tuần tự các lượt ASR có ít nhất bốn từ với kịch bản theo độ trùng từ, ngưỡng 0,72 và khoảng cách tối thiểu 0,15 với vai khác. Chỉ thay vai cho phép phân tích phụ. Không đưa kịch bản vào ASR, không gán cảm xúc từ sentiment. Nhánh phụ có thông tin tham chiếu và có thể sai. Không dùng nó làm kết quả triển khai hay gợi ý của người duyệt.
- Nếu khách không được nhận vai hoặc mọi lượt khách đều bị từ chối, kết quả D có thể trùng C. Khi đó chưa có bằng chứng cho giá trị tăng thêm của cảm xúc. Kiểm tra tỷ lệ cuộc thiếu vai, lượt tự chốt của khách và lý do từ chối trước khi nghĩ đến chỉnh ngưỡng.

## 3. Tập kiểm tra nhận diện cảm xúc riêng

Chỉ dùng dữ liệu có quyền xử lý, mỗi WAV có một nhãn độc lập cho cả đoạn. Đặt gold-clips.csv tại ~/ser-clips. Tên nhãn hợp lệ gồm neutral, happy, sad, angry. Ví dụ định dạng dưới đây không phải số liệu.

~~~csv
path,group,label,split
audio/001.wav,S01,neutral,dev
audio/002.wav,S02,angry,test
~~~

Dùng cùng một mã nhóm cho cùng người nói, tránh để cùng cuộc hoặc cùng người lọt sang tập khác. CSV có thể chứa train, dev và test. CLI chặn nhóm trùng giữa các tập và đường dẫn lặp, đồng thời kiểm tra PCM lặp trong mẫu chọn. Người phụ trách kiểm tra thêm nguồn huấn luyện và trùng nội dung giữa các tập. Cố định mọi quyết định trên dev, chạy test một lần cho cấu hình đã khóa. Chọn số đoạn phù hợp với số hàng của từng tập.

~~~bash
bash scripts/lab_ftisu.sh --split dev --root "$HOME/ser-clips" --n 8 --inspect
bash scripts/lab_ftisu.sh --split dev --root "$HOME/ser-clips" --n 8 --stress --out "$HOME/ser-dev01"
bash scripts/lab_ftisu.sh --split test --root "$HOME/ser-clips" --n 8 --out "$HOME/ser-test01"
~~~

Mỗi nhánh lấy trung bình xác suất theo thời lượng các đoạn do worker tách. Nhánh thiếu dự đoán không được tính cho WAV đó. UAR là trung bình recall bốn lớp. Đường ngưỡng giữ các WAV có xác suất cao nhất sau gộp đạt ngưỡng, mẫu số độ phủ gồm cả tệp lỗi. Điểm tự chốt gốc chỉ giữ WAV có tất cả lượt AUTO_ACCEPT và cùng nhãn với dự đoán gộp. Tỷ lệ sai chỉ tính trên phần giữ lại. Không tuyên bố bảo đảm conformal cấp cuộc từ quy ước gộp này.

## 4. Người thật duyệt bằng lịch riêng

`--kit` dùng được cho 1–32 cuộc OneVoice. Mỗi cuộc có bốn người khác nhau nhận một trong bốn điều kiện. Với 8 cuộc, mỗi người nhận 8 lượt, tổng cộng 32 lượt. A chỉ nghe, B thêm ASR, C thêm từ khóa, D thêm diễn biến cảm xúc. Chỉ dùng kết quả worker gốc ở điều kiện sạch.

1. Hai người độc lập nghe WAV trong pilot/audio, lập gold-a.csv và gold-b.csv, hòa giải thành gold.csv trước khi xem gợi ý. Theo [quy ước bằng chứng](studio.md#chấm-bằng-chứng). Không dùng needs_attention làm đáp án mốc.
2. Mỗi người duyệt chỉ nhận thư mục audio và một lịch plan-Rxx.json trong assignments. Mở [Thử nghiệm QA](https://isemotalk.app/study), chọn lịch riêng rồi chọn cùng lúc các WAV. Ứng dụng kiểm tra mã băm WAV trước khi phát. Không tải WAV lên hệ thống cuộc gọi. Tải kết quả từng lượt vào pilot/trials. Không gửi đáp án hay lịch của người khác.
3. Chuyển đáp án và kết quả bằng PowerShell.

~~~powershell
scp .\ov-pilot01\pilot\gold.csv emotalk@ftisu:ov-pilot01/pilot/gold.csv
scp -r .\ov-pilot01\pilot\trials emotalk@ftisu:ov-pilot01/pilot/
~~~

Trên FTISU chạy lệnh sau, rồi lấy summary.json theo đường dẫn được in và mở tab báo cáo A/B/C/D ở /compare.

~~~bash
cd ~/isemotalk-main && bash scripts/qa_ftisu.sh score ~/ov-pilot01/pilot
~~~

Giữ cases.csv riêng. Xem [quy trình QA](qa-ftisu.md) cho cách diễn giải và đợt dùng cuộc nghiệp vụ. Không gộp nguồn tổng hợp và thực tế. Đặt trước chỉ số chính, ví dụ tỷ lệ tìm đúng sự kiện trong 30 giây nghe khác nhau. Nêu cả số cuộc D tìm thêm, bỏ sót và thời gian chênh lệch. Tách chất lượng xếp hạng máy khỏi giá trị hỗ trợ người dùng.

## 5. Thử [Hỗ trợ trực tiếp](https://isemotalk.app/live)

Dùng HTTPS, cho phép micro khi cần, chỉ dùng đoạn được phép và có đồng thuận của hai bên. Mở bằng tài khoản admin. Tránh chạy cùng thí nghiệm lô.

- **Phát lại 1×** phát WAV 1–540 giây, tối đa 60 MB. Trình duyệt giải mã tệp rồi chỉ chuyển các mẫu đã phát cho bộ phát hiện giọng. Chọn đúng kênh nhân viên cho bản stereo tách người. Mono giữ vai chưa rõ.
- **Một micro** dùng micro máy này, giữ vai chưa rõ. Thử nói một yêu cầu hoàn tiền rồi dừng một nhịp. Kiểm tra đúng nội dung ASR, mốc và thời gian phản hồi. Thử thêm một câu phủ định để tìm báo nhầm.
- **Nhân viên và khách hàng** dùng hai trình duyệt đã đăng nhập, hai tai nghe trên cùng mạng cho phép kết nối ngang hàng. Nhân viên mở phòng rồi gửi riêng mã một lần. Máy kia chọn Khách hàng và nhập mã. Không đưa tài khoản nội bộ cho người ngoài. Không có máy chủ TURN, không tích hợp tổng đài. Nếu mạng cô lập thiết bị, chuyển sang micro hoặc WAV. Kết thúc từ một trong hai máy.

Studio gom từng đoạn giọng dài tối đa 6 giây, có khoảng chờ im lặng khoảng 460 ms. Truyền PCM qua HTTP đến worker hiện tại. Đây là phân tích gần thời gian thực theo đoạn. P50/P95 tính từ cuối tín hiệu giọng phát hiện đến khi trình duyệt nhận kết quả, gồm chờ và truyền, chỉ trên các đoạn thành công. Không dùng độ trễ này để suy ra thời gian từ đầu câu đến gợi ý. Kiểm tra số đoạn bỏ và dở cùng độ trễ. Câu dài có thể bị cắt, tiếng nền có thể kích hoạt nhầm.

Một tiến trình web giữ một phòng tối đa 10 phút, mất liên lạc máy chủ phòng quá 45 giây thì hết hạn. Tối đa 240 yêu cầu hoặc 900 giây tính phí làm tròn lên từng đoạn, vẫn chịu hạn mức tài khoản. Chỉ máy chủ phòng admin gửi phân tích, từng đoạn một. Hàng đợi web đang có việc sẽ khiến đoạn mới bị từ chối. Trình duyệt bỏ đoạn chờ quá 10 giây hoặc khi đã có ba đoạn chờ. Web xóa WAV tạm khi yêu cầu hoàn tất, không tạo cuộc trong hàng đợi. Dừng phiên không đảm bảo hủy tác vụ đã gửi tới GPU.

ABSTAIN không cho phép khẳng định cảm xúc. Từ khóa độc lập vẫn có thể gợi ý làm rõ. Nhắc về chuyển biến cần hai lượt khách liên tiếp được chấp nhận, cách nhau tối đa 30 giây và độ tin cậy lượt sau từ 0,6. Gợi ý cùng loại cách nhau ít nhất 20 giây. Đánh giá từng gợi ý, kết thúc, duyệt các lượt còn nghi ngờ rồi chọn **Xuất số đo** trước khi đổi chế độ. Ghi riêng ánh xạ mã phiên với nguồn WAV nếu cần nghe lại. Không có bản ghi mic để phát lại từ nhật ký.

## 6. Tổng hợp phản hồi

Trong PowerShell, để mỗi phiên đúng một bản xuất cuối cùng vào thư mục feedback. Dùng thư mục đích mới mỗi đợt.

~~~powershell
scp -r .\feedback emotalk@ftisu:feedback01
~~~

~~~bash
cd ~/isemotalk-main
python3 -I scripts/assist_report.py ~/feedback01 --out ~/feedback-report01
~~~

summary.json tách worker, mô phỏng và phiên không có kết quả, chia tiếp theo chế độ và nguồn vai. P50/P95 gộp trên từng đoạn. Tỷ lệ hữu ích chỉ tính trên gợi ý đã chấm. Báo cả số bỏ trống, sai và trễ. review-private.json giữ mã phiên và mốc chưa rõ để người duyệt thứ hai kiểm tra, ưu tiên bất đồng. Nhật ký không chứa nội dung lời thoại, âm thanh, mã phòng hoặc thông tin đăng nhập. Đây là phản hồi tự nguyện, chưa chứng minh quan hệ nhân quả và chưa dùng huấn luyện tự động.
