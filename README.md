# ISEmoTalk

Công cụ thẩm định cuộc gọi tiếng Việt. Chuyên viên QA nghe lại đoạn ghi âm, xác nhận vai người nói, ghi dẫn chứng cho từng nhận xét và theo dõi cam kết với khách hàng. Hàng đợi gán nhãn cảm xúc có trạng thái riêng.

**[Hướng dẫn Studio, quy tắc và thử nghiệm A/B/C/D](docs/studio.md)** · [Đo chi phí xử lý và giám sát](docs/operations.md) · [Thay đổi](CHANGELOG.md) · [Kiểm tra dữ liệu](data_pipeline/README.md)

## Chạy thử cục bộ

Dùng Node 24, npm, Python 3.12, FFmpeg, FFprobe và libsndfile. Khi npm cần biên dịch SQLite, cài thêm Python, make và trình biên dịch C++. Trên Linux hoặc macOS, tạo môi trường thử độc lập.

~~~bash
npm ci
npm run check
python3.12 -m venv inference/.venv
inference/.venv/bin/python -m pip install -r inference/requirements-core.txt
read -rs -p "Mật khẩu admin " ISEMO_ADMIN_PASSWORD && echo
read -rs -p "Mật khẩu QA " ISEMO_QA_PASSWORD && echo
export ISEMO_ADMIN_PASSWORD ISEMO_QA_PASSWORD
export ISEMO_DATA_DIR="$(mktemp -d)"
npm run seed:demo
npm run dev
~~~

Mở [trang cục bộ](http://127.0.0.1:5173). Dùng tài khoản `admin` hoặc `qa_reviewer`. Hai mật khẩu phải khác nhau, mỗi mật khẩu ít nhất 12 ký tự. Mật khẩu chỉ khởi tạo khi DB chưa có người dùng. Dữ liệu mẫu mang nhãn mô phỏng. Trên Windows, dùng Python của `inference\.venv\Scripts` và đặt các biến môi trường trong PowerShell. Lệnh npm tự chọn Python theo hệ điều hành, hoặc theo `ISEMO_PYTHON`.

### Docker Compose cho demo CPU

Đặt hai biến mật khẩu bên trên và một khóa riêng cho dịch vụ suy luận bằng `export INFERENCE_API_KEY="$(openssl rand -hex 32)"`. Chạy `docker compose up --build`, rồi mở [demo trên máy](http://127.0.0.1:3301). Cổng inference chỉ mở trong mạng Compose. Tài khoản và bản ghi nằm trong volume demo. Dùng `docker compose down` để dừng và giữ dữ liệu. Không trỏ tunnel vào môi trường HTTP thử nghiệm này.

### Kiểm tra trên Linux

~~~bash
source inference/.venv/bin/activate
python -m pip install -r inference/requirements-test.txt
python -m pip install 'torch==2.16.0+cpu' --index-url https://download.pytorch.org/whl/cpu
npm run check
ruff check inference data_pipeline scripts monitoring
python -m unittest discover -s scripts -p 'test_*.py'
python -m pytest -q data_pipeline
npm run test:inference
python scripts/smoke-local.py
~~~

Lệnh cuối tạo DB tạm và khởi động hai dịch vụ trên loopback. Nó thử đăng nhập, tải WAV nhân tạo, nhận kết quả mock qua multipart, kiểm tra thời gian, quyền xóa và đăng xuất. Cần có bản build web. Không dùng bản ghi thật cho demo.

## Kiến trúc

| Thư mục | Vai trò |
| --- | --- |
| src | React, Studio, hàng đợi, phân tích và thử nghiệm QA |
| shared | Quy tắc hoàn tất, dẫn chứng, gợi ý đoạn nghe dùng chung |
| server | Express, SQLite, phiên đăng nhập, hàng đợi, báo cáo và lịch sử |
| inference | FastAPI, bộ chuyển đổi ASR, tách người nói và nhận diện cảm xúc |
| data_pipeline | Công cụ kiểm tra dữ liệu của giai đoạn nghiên cứu trước |
| docs/history, docs/phase1, docs/phase2 | Tài liệu theo từng giai đoạn, có thể khác bản hiện tại |

Trình duyệt chỉ truy cập web. Express chuyển âm thanh tới worker bằng multipart khi cấu hình `INFERENCE_TRANSPORT=multipart`. Thẻ Lịch sử hiển thị thời gian đo tại worker nếu phiên bản worker có gửi. Mốc nhận kết quả ở Express có thể trùng nhau. Thiếu số đo hoặc bỏ qua một bước sẽ không hiện thời gian giả.

## Bản chạy thật và cập nhật

- Dùng `dev` cho thay đổi tiếp theo. `main` giữ phiên bản đã kiểm tra. Lưu SHA từng lần đưa lên máy. Từ một checkout sạch dùng `git pull --ff-only origin dev` hoặc thay dev bằng main theo nhánh đang chạy. Nếu FTISU có thay đổi riêng, tạo worktree mới và so sánh trước. Không chép đè cấu hình, dữ liệu hay bundle.
- `npm run check` chỉ lint, kiểm tra kiểu, kiểm thử và build. Nó không đổi dịch vụ đang chạy. Cần sao lưu SQLite nhất quán bằng SQLite backup API, thư mục ghi âm và cấu hình riêng trước khi chuyển phiên bản. Dùng DB thử độc lập. Bản rollback phải tương thích với DB hoặc khôi phục từ bản sao phù hợp.
- Express production yêu cầu `NODE_ENV=production`, `ISEMO_PUBLIC_ORIGIN` là HTTPS không có dấu / cuối, `ISEMO_DATA_DIR` ngoài repo và bản build tĩnh. Chỉ tin một proxy trên loopback có kiểm soát, giữ Host gốc và ghi đè X-Forwarded-Proto. Không bật chế độ thử nghiệm. Đặt `INFERENCE_BASE_URL`, `INFERENCE_API_KEY` trùng khóa `ISEMO_API_KEY` của worker và tắt endpoint đường dẫn riêng bằng `ISEMO_ALLOW_PATH_ENDPOINTS=0` trên worker.
- Xem [hạn mức web](docs/studio.md#hạn-mức-và-vận-hành). Hai hạn mức phải được đặt rõ khi sử dụng máy chung. Xem thêm [tùy chọn cô lập worker Linux](docs/studio.md#tùy-chọn-cô-lập-tác-vụ-suy-luận-trên-linux) khi cần giới hạn thời gian. Không chạy đồng thời nhiều worker trên cùng bộ dữ liệu khi chưa phân bổ tài nguyên.
- Bản thật RA-ALSER v2.2 cần môi trường mô hình riêng, checkpoint, manifest, calibration và SHA-256 đã xác minh. Dùng `inference/export_reference_dev.py` và `inference/verify_parity_dev.py` theo hướng dẫn `--help` với dữ liệu DEV được phép sử dụng. Test CPU với fixture không chứng minh độ khớp tại FTISU. Không lưu khóa, kết quả riêng, dữ liệu cuộc gọi hay trọng số lên GitHub.
