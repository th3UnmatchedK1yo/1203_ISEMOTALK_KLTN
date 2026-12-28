# Sử dụng Studio

- **Hàng đợi QA** tách ưu tiên nghe, rà nhãn AI và việc sau QA. Chọn tiêu đề để mở cuộc gọi. Hai bộ lọc ABSTAIN và bất đồng vẫn cho xem cả lượt đã duyệt.
- **Thẩm định cuộc gọi** cho phép chọn từng câu, sửa lời, đổi vai hoặc giữ “Chưa gán vai”. Lưu nháp sau khi thay đổi lời hoặc vai. Kiểm tra lại phiếu cũ và chốt lại kết luận. Mô hình không chạy lại khi sửa chữ.
- **Nghe đối chiếu** gợi ý theo từ khóa khách hàng, diễn biến cảm xúc và cờ của người duyệt. Các đoạn sát nhau được gộp sau khi cộng một giây ngữ cảnh mỗi bên. Bấm mốc để nghe. Chú ý phủ định, chồng tiếng và lỗi ASR. Tổng giây gợi ý chỉ mô tả phạm vi trích đoạn.
- **Phiếu QA** ghi vấn đề, cách nhân viên xử lý, kết quả ở cuối cuộc và một lượt làm căn cứ. Chọn lời thoại bên trái rồi bấm Dẫn lượt. Bốn tiêu chí v1 là khung mẫu cho cuộc gọi hỗ trợ. Cần thống nhất với người phụ trách trước khi lấy làm chuẩn chính thức. Mục chưa đạt phải có dẫn chứng riêng và lý do.
- **Kết luận** tách quy trình nhân viên và cảm xúc khách hàng. Thiếu vai thì chọn chưa đủ căn cứ cho chiều tương ứng và ghi giới hạn. Kết luận vi phạm đòi cờ tại dẫn chứng của mục chưa đạt. Rủi ro leo thang đòi cờ ở lượt của khách. ABSTAIN còn chờ không cản chốt nghiệp vụ. Có thể ghi gợi ý hướng dẫn nhân viên và việc cần theo dõi. Người phụ trách là ghi chú nội bộ. Hệ thống không tự gọi, gửi thông báo hoặc cấp quyền.
- **Kiểm tra AI** cho phép đối chiếu hai nguồn, gán nhãn, dùng Alt+N để đến lượt tiếp theo và Alt+1…4 cho trung tính, vui, buồn, giận. Cần lưu thay đổi. Chỉ sửa nhãn AI hoặc cập nhật theo dõi sẽ giữ kết luận phiếu đã chốt. Khi đổi lời, vai hoặc nội dung phiếu, lưu nháp để mở lại.
- **Lịch sử** lưu các phiên bản trong nhật ký trước và sau. **Xuất báo cáo** cho phép chọn phiếu rút gọn theo đúng phiên bản đã chốt. Phiếu rút gọn bỏ tên, ghi chú, lời thoại và audio, vẫn có mã cuộc gọi và mốc thời gian. Các tệp bằng chứng, CSV và feedback chứa thông tin khác. Kiểm tra quyền trước khi chia sẻ.
- **Phân tích** thống kê từng tiêu chí, kết quả cuộc gọi và số cuộc cũ đã chốt chưa có phiếu. Nếu cần số liệu thực, chọn đúng nguồn. Dữ liệu mô phỏng hoặc nhập ngoài phải báo cáo riêng.

## Quy tắc đang dùng

Điểm để xếp thứ tự nghe nằm trong khoảng 0–85. Tỷ lệ giây tiêu cực của khách đóng góp tối đa 40 khi đạt 50% thời lượng có nhãn dùng được, chuyển xấu góp 10 mỗi lần với tối đa 20, chuỗi tiêu cực kéo dài góp 25. Ngưỡng trung bình 25 và cao 50 là quy ước. Không dùng điểm này như xác suất vi phạm. ABSTAIN và bất đồng giữa hai nhánh không được cộng điểm.

Các đoạn nói chồng nhau được hợp lại. Chuỗi tiêu cực đòi ít nhất ba lượt liên tiếp hoặc 20 giây lời nói tiêu cực, cắt chuỗi khi khoảng nghỉ vượt ba giây. Chưa có khách hoặc thiếu nhãn khả dụng hiển thị N/A. Tỷ lệ trong chi tiết dùng giây, tổng hợp nhãn trên trang Phân tích dùng lượt. Trạng thái chưa đủ căn cứ của QA được lưu riêng.

## Đo thử trên web

Mục **Thử nghiệm QA** so sánh cùng nhiệm vụ bảy lựa chọn và một mốc dẫn chứng. A chỉ phát bản ghi. B thêm transcript gốc và vai. C thêm các gợi ý nghe theo quy tắc từ khóa và diễn biến cảm xúc trên dữ liệu gốc. Không dùng cờ, lời đã sửa hay nhận xét của người thẩm định trước. So sánh C với B đo tác dụng chung của gói gợi ý. Không thể suy ra đóng góp riêng của mô hình cảm xúc.

1. Chuẩn bị các cuộc có ghi âm được phép dùng, cùng phiên bản và cùng nguồn. Định nghĩa đáp án độc lập trước khi xem kết quả thử. Dùng mã người duyệt ẩn danh.
2. Phân công trước theo vòng. Ví dụ với ba người, cuộc đầu dùng A/B/C, cuộc sau dùng B/C/A, tiếp theo dùng C/A/B. Đổi thứ tự cuộc theo người để giảm ảnh hưởng luyện tập. Mỗi người chỉ làm một lần trên mỗi cuộc. Hệ thống chưa tự phân nhóm hoặc khóa quyền xem ở màn khác.
3. Nhập mã người duyệt, mã cuộc gọi và điều kiện đã phân. Chuẩn bị sẵn âm thanh rồi bấm bắt đầu. Thời gian tính đến khi nộp, bao gồm lúc tạm dừng, chuyển tab và chờ phát. Số giây đã phát lấy hợp các khoảng đã phát của trình duyệt, không đo sự chú ý. Ghi nhận mốc đầu tiên, cho phép đổi mốc dẫn cuối. Không mở Studio hoặc các đáp án trong lúc đo.
4. Mỗi lượt tải một trial-*.json. Giữ các tệp của một đợt trong một thư mục. Không có transcript, audio hay tên người dùng trong tệp. File vẫn chứa mã cuộc gọi và mã người duyệt.
5. Chạy bằng Python tiêu chuẩn từ thư mục gốc của repo. Dùng scripts/gold-template.csv để lập gold.csv nếu có đáp án độc lập.

~~~bash
python3 -I scripts/study_summary.py ./trials
python3 -I scripts/study_summary.py ./trials --gold ./gold.csv
~~~

Bốn trường open, need, solution, closing nhận pass, miss, na hoặc unclear. Trường op nhận compliant, minor_issue, violation hoặc inconclusive. Trường emo nhận confirmed_calm, customer_frustrated, escalated_risk hoặc inconclusive. Trường outcome nhận resolved, pending, unresolved hoặc unclear.

Công cụ chặn trùng cặp người duyệt và cuộc gọi, tách nhóm nguồn, chỉ đối chiếu cuộc đủ A, B và C. Chênh lệch là trung vị của hiệu thời gian trong từng cuộc, sau khi lấy trung vị mỗi điều kiện. Giá trị âm cho biết C nhanh hơn ở phép đo đó. Xem kèm mức trùng đáp án theo từng mục và số vi phạm bỏ sót. Không có đáp án hoặc không đủ mẫu thì trường tương ứng để null. Không dùng lượt chạy mô phỏng để công bố hiệu quả thực tế.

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
