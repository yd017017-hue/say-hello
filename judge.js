// judge.js · 인사 판정 엔진 (손대지 않는 파일)
// 한 번 말할 때마다: 닮은 정도 → 웃는 표정 → 목소리 크기 순서로 확인 → 모두 통과하면 성공 +1
//   닮은 정도가 기준 아래    → "retry"   (다시 한번 해봐요)
//   말은 맞는데 웃지 않음     → "nosmile" (웃으면서 말해 봐요)
//   말은 맞는데 목소리가 작음 → "quiet"   (조금 더 크게)
//   모두 기준 이상          → "success", 반복 횟수를 채우면 "done"

export class GreetJudge {
  constructor(cfg) {
    this.setConfig(cfg);
    this.count = 0;
    this.tries = 0;
    this.bestMatch = 0;
    this.maxVolume = 0;
    this.maxSmile = 0;
    this.done = false;
  }

  setConfig({ match, volume, smile, reps }) {
    this.match = Number(match);
    this.volume = Number(volume) || 0;
    this.smile = Number(smile) || 0;
    this.reps = Number(reps);
  }

  // sim: 닮은 정도 0~1
  // vol: 목소리 크기 0~1, smile: 웃는 표정 0~1 (잴 수 없으면 null → 그 조건은 건너뜀)
  update(sim, vol, smile) {
    if (this.done) return [];
    this.tries += 1;
    if (sim > this.bestMatch) this.bestMatch = sim;
    if (vol != null && vol > this.maxVolume) this.maxVolume = vol;
    if (smile != null && smile > this.maxSmile) this.maxSmile = smile;

    if (sim < this.match) return ["retry"];
    if (smile != null && this.smile > 0 && smile < this.smile) return ["nosmile"];
    if (vol != null && this.volume > 0 && vol < this.volume) return ["quiet"];

    this.count += 1;
    const events = ["success"];
    if (this.count >= this.reps) {
      this.done = true;
      events.push("done");
    }
    return events;
  }

  summary() {
    return {
      success: this.count,
      tries: this.tries,
      bestMatch: Math.round(this.bestMatch * 100) / 100,
      maxVolume: Math.round(this.maxVolume * 100) / 100,
      maxSmile: Math.round(this.maxSmile * 100) / 100,
    };
  }
}
