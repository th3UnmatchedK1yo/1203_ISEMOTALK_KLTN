# Đo thời gian xử lý và giám sát ISEmoTalk

Cả hai công cụ chạy riêng. Cập nhật web, vào `/study`, mở `/compare` hoặc đọc tệp JSON đều không kích hoạt chúng. Luồng [A/B/C/D](studio.md) đo công việc người duyệt trên một kết quả đã lưu. Benchmark bên dưới đo phần xử lý âm thanh. Không dùng thời gian thẩm định để tính tiền GPU.

## Kiểm tra web đang phục vụ trên FTISU

Trong thư mục nguồn `~/isemotalk-main`, chạy `python3 -u scripts/release_web.py verify`. Lệnh lấy phiên bản từ thư mục service đang chạy. Phiên bản này có thể khác HEAD của thư mục nguồn. Khi có cảnh báo, xem đường dẫn và mã HTTP hoặc lỗi DNS, TLS, timeout. Không cần chuyển phiên bản lần nữa chỉ để xác minh. Chỉ dùng `deploy` để chuyển sang bản mới và `rollback` khi thực sự cần phục hồi bản trước.

## Chạy thử trên CPU

Từ thư mục repo trong môi trường thử đã cài phụ thuộc inference và FFmpeg, chọn thư mục đầu ra chưa tồn tại.

~~~bash
cd inference
python3 -m app.benchmark --demo --out ../outputs/benchmark-demo
~~~

Mở **So sánh phương pháp → Chi phí xử lý** và chọn `benchmark.json`. Mẫu tự tạo sử dụng âm thanh im lặng và adapter mô phỏng. Không có ước tính tiền, VRAM hoặc kết luận nghiên cứu từ lần này.

## Đo worker thực trên máy được phân bổ

Xem [lệnh chạy hai thứ tự, kiểm tra CUDA và khoảng tin cậy](qa-ftisu.md#5-đo-gpu-trên-ftisu).

Dùng bản ghi được phép xử lý và đặt lịch riêng. Công cụ tạo thêm tiến trình có thể nạp mô hình, không đi qua hạn mức web hoặc hàng đợi của worker trực tuyến. Không chạy nếu GPU dùng chung chưa được phân bổ đủ tài nguyên. Không khởi động lại dịch vụ đang chạy. Không dùng bản ghi TEST, dữ liệu khách hàng chưa được phép hoặc khóa trong lệnh.

Dùng Python 3.12 từ môi trường đã xác minh, với biến môi trường như khi chạy worker thực. Cần bộ trọng số và Java/VnCoreNLP cục bộ, `ISEMO_MODE=real`, `ISEMO_ASR=phowhisper_shared`, `ISEMO_ASR_MODEL=vinai/PhoWhisper-base`, `ISEMO_ASR_DEVICE=cuda` hoặc `cpu`, `ISEMO_SER=checkpoint`, `ISEMO_SER_FACTORY=app.adapters.ra_alser_v2_2:load_ra_alser_v2_2`, `ISEMO_SER_CONFIG` trỏ tới `backbone_manifest.json`, thiết lập kiểm tra bundle và cấu hình tách người nói của bản đã duyệt. Không bật chế độ bỏ qua xác minh. Nếu dùng `ISEMO_ALLOW_PATH_ENDPOINTS=0`, giữ cách nạp khóa cục bộ của worker. Chương trình không gọi HTTP tới worker hay tự tải mô hình.

Ví dụ trong thư mục `inference` sau khi đã nạp đúng môi trường, thay hai đường dẫn bằng tệp được phép xử lý.

~~~bash
python3 -m app.benchmark --audio /path/call01.wav /path/call02.wav \
  --repeats 3 --agent-channel 0 --timeout 900 --out ../outputs/worker-run-01
~~~

Dùng chung quy ước kênh trong một lượt chạy. Với stereo đủ tách biệt, 0 là kênh đầu dành cho nhân viên và 1 là kênh sau. Trên mono với bộ tách người nói tắt, vai nói chưa được gán. Giới hạn 1–100 tệp, 1–20 vòng, thời hạn tính bằng giây cho từng cấu hình. Chạy tuần tự từng tiến trình.

| Cấu hình | Công việc |
| --- | --- |
| asr | Giải mã, PhoWhisper dùng chung và tách người nói nếu cần. Giữ bước trích đặc trưng trong ASR, bỏ bước SER. |
| shared | Thêm SER bằng đặc trưng encoder đã có của từng đoạn. |
| reencode | Giữ lời thoại, thời gian, vai và chỉ số chất lượng ASR. Chạy lại encoder cho SER với cùng trọng số. |

`reencode` đo chi phí tính lại đặc trưng, không nạp encoder thứ hai thường trú. Chương trình kiểm tra đầu vào, lời thoại, phiên bản mô hình, thiết bị và số mẫu. `same_outputs` chỉ so nhãn hợp nhất và quyết định tự nhận hay từ chối giữa hai cách chạy SER, không đảm bảo mọi xác suất trùng nhau. Khi khác, web ẩn kết luận về tỷ lệ giảm thời gian với cùng đầu ra.

- `measurements.csv` ghi lần đầu trên tệp thứ nhất sau khi khởi tạo adapter, kể cả phần nạp lười, rồi từng tệp trong các vòng sau. Không gồm thời gian tạo tiến trình. Không xuất tên tệp, transcript, nhãn từng câu hay âm thanh.
- `benchmark.json` tổng hợp thời gian xử lý sau lần đầu. P50 là trung vị, P95 là quan sát thứ `ceil(0.95 × n)` sau khi sắp tăng. Ít mẫu thì P95 dễ trùng giá trị lớn nhất. VRAM là đỉnh cấp phát của PyTorch trong tiến trình đo trên thiết bị CUDA đầu tiên nhìn thấy. Số dùng chung cả GPU được quan sát riêng.
- RTF bằng tổng thời gian xử lý chia tổng thời lượng của các bản ghi đã xử lý, cùng đơn vị giây. Chi phí tăng thêm trên một giờ ghi âm bằng đơn giá máy theo giờ nhân `RTF_shared − RTF_asr`. Đây là ước tính tính theo thời gian máy bận. Không gồm lưu tệp, truyền file, xếp hàng, thời gian người duyệt hay giá thuê cố định. Giữ kết quả âm và ghi lại tải máy khi đo. Cùng tập và thứ tự tệp mới có thể đối chiếu các lần đo.
- Lưu mã commit, môi trường, cấu hình và hai tệp kết quả riêng tư. Ước tính chi phí tách biệt với chất lượng QA. Để đo giá trị gợi ý cảm xúc, đối chiếu D với C trên cùng ngân sách nghe và đáp án độc lập.

## Prometheus và Grafana tùy chọn

Bộ này dùng Docker Compose riêng, không liên kết tunnel. Chỉ chạy khi máy cho phép. Script trên máy chủ mở SQLite ở chế độ chỉ đọc, mỗi 30 giây ghi một bản tổng hợp vào `monitoring/snapshot/metrics` với quyền 0600. Không đưa thư mục DB, model hoặc cấu hình dịch vụ vào container. Để thư mục snapshot riêng, không đặt tệp khác vào đó. Nếu không cập nhật trong 90 giây, cầu nối trả HTTP 503 để Prometheus nhận biết nguồn mất kết nối.

Trong terminal thứ nhất, từ thư mục repo, thay đường dẫn DB nếu dùng máy thử.

~~~bash
python3 -I scripts/metrics_snapshot.py --db "$HOME/isemotalk-prod-data/isemotalk.db" --watch
~~~

Chỉ thêm `--gpu-index 0` nếu được phép đọc số liệu toàn GPU qua `nvidia-smi`. Khi không truyền tùy chọn này, không gọi công cụ GPU. Trong terminal thứ hai với Docker Compose trên Linux, dùng tài khoản có quyền đọc bản tổng hợp và mật khẩu riêng.

~~~bash
export LOCAL_UID="$(id -u)" LOCAL_GID="$(id -g)"
read -rs -p 'Mật khẩu Grafana mới ' ISEMO_GRAFANA_PASSWORD && echo
export ISEMO_GRAFANA_PASSWORD
docker compose -f monitoring/compose.yaml up -d
~~~

Chỉ Grafana lắng nghe ở 127.0.0.1 cổng 13001. Prometheus và cầu nối nằm trong mạng nội bộ. Truy cập từ máy cá nhân qua SSH port forwarding trên kết nối FTISU được cấp, ví dụ thêm `-L 13001:127.0.0.1:13001` vào lệnh SSH. Mở [Grafana cục bộ](http://127.0.0.1:13001), đăng nhập `admin` bằng mật khẩu đã chọn lần đầu. Tìm thư mục ISEmoTalk. Mật khẩu đặt lần đầu được lưu trong volume Grafana, thay đổi biến sau đó không thay mật khẩu trong volume.

| Bảng | Phạm vi |
| --- | --- |
| System Overview | Tải một phút, RAM khả dụng, dung lượng trống, thời gian máy chạy và độ mới của dữ liệu |
| GPU & Inference | GPU toàn máy nếu bật, hàng đợi mọi nguồn và thời gian từng bước trên tối đa 200 cuộc tải lên mới nhất đã xử lý bằng mô hình thật |
| AI Model Reliability | Phân phối nhãn tự nhận, độ tin cậy trung bình, bất đồng trên các lượt có cờ và tỷ lệ ABSTAIN. Không suy ra độ chính xác khi thiếu nhãn chuẩn. |
| QA Operations | Số cuộc hoàn tất cả OP và EMO, tồn đọng và tỷ lệ khác nhãn trên các lượt tự nhận đã đối chiếu, lời thoại giữ nguyên |

Các bảng AI và QA chỉ dùng cuộc sẵn sàng từ mô hình thật. Khi thiếu mẫu, không thay bằng số 0. RTF vận hành dùng tổng thời gian các bước worker chia thời lượng ghi âm của đúng các cuộc có số đo đầy đủ, bỏ qua bước tách người nói khi worker chủ động bỏ qua. Mốc kết thúc do web ghi không dùng để suy diễn thời gian. Chưa thu lưu lượng HTTP, tỷ lệ lỗi HTTP hay thời gian thao tác từng người từ máy chủ. Đo thời gian người duyệt trong thử nghiệm độc lập.

Dừng trình ghi bằng Ctrl+C. Chạy `docker compose -f monitoring/compose.yaml down` ở terminal thứ hai để dừng các container và giữ volume. Prometheus giới hạn lưu lịch sử theo 7 ngày và 256 MB. Không public Grafana hoặc gửi mật khẩu, tệp môi trường hay DB vào chat.
