# ISPL GPU Monitor

연구실 GPU·CPU 서버 상태를 보는 대시보드입니다. GitHub Pages로 배포합니다.

- **실시간 모니터링**: GPU별 사용률·메모리·온도, CPU 서버 상태
- **사용률 통계**: 일간·주간·월간 GPU 사용률과 점유율, GPU별 평균, 월별 추이
- **GPU 예약**: 날짜별 예약 타임라인, 예약 등록·취소 (연구실 공용 예약 시트 사용)
- **학회·저널**: 학회 마감 D-day, 스페셜 이슈, 저널 지표
- 라이트·다크 모드 전환

## 데이터

| 화면 | 데이터 | 출처 |
|---|---|---|
| 실시간 모니터링 | `data/server_status.json` | 이 저장소와 [DonghoLEE-CV/gpu-dashboard](https://github.com/DonghoLEE-CV/gpu-dashboard) 중 더 최신 것 |
| 사용률 통계 | `data/usage_hourly.json` | 위 두 저장소의 `server_status.json` 커밋 기록을 시간 단위로 평균 (`scripts/build_usage.py`) |
| GPU 예약 | 연구실 공용 예약 시트 | Google Apps Script |
| 학회·저널 | `conferences.json` 등 | DonghoLEE-CV/gpu-dashboard |

서버 상태 수집 스크립트와 학회 데이터는 DonghoLEE-CV/gpu-dashboard 저장소의 것을 읽어서 씁니다. 화면과 코드는 이 저장소에서 새로 작성했습니다.

## 사용률 통계 갱신

`.github/workflows/usage.yml`이 매시간 `scripts/build_usage.py`를 실행해 `data/usage_hourly.json`을 다시 만들고, 바뀐 내용이 있으면 커밋합니다. Actions 탭에서 **Update usage stats → Run workflow**로 바로 실행할 수도 있습니다.

```bash
# 로컬에서 직접 만들 때
git clone --bare https://github.com/DonghoLEE-CV/gpu-dashboard.git /tmp/upstream.git
python3 scripts/build_usage.py --repo /tmp/upstream.git --repo . --out data/usage_hourly.json
```

- **GPU 사용률**: nvidia-smi가 보고한 GPU utilization의 평균
- **GPU 점유율**: GPU 메모리를 1GB 넘게 쓰고 있던 시간의 비율
- 15분 간격 기록을 시간 단위로 평균하고, 하루·주·달은 시간별 값을 같은 비중으로 평균합니다 (KST 기준).

## 접속

처음 화면의 비밀번호는 연구실 대시보드와 같습니다. 정적 페이지라 잠금은 가벼운 가림막일 뿐 보안 장치는 아닙니다.
