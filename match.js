// match.js · 알아들은 말과 목표 말이 얼마나 닮았는지 계산 (손대지 않는 파일)

// 띄어쓰기, 문장부호를 지우고 한글·영문·숫자만 남깁니다.
// "안녕 하세요?" → "안녕하세요"
export function normalize(text) {
  return String(text || "").replace(/[^0-9A-Za-z가-힣]/g, "").toLowerCase();
}

// 두 글자열이 몇 글자 달라야 같아지는지 셉니다 (바꾸기·넣기·빼기 1번 = 1)
function editDistance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = keep;
    }
  }
  return prev[b.length];
}

function score(a, b) {
  const len = Math.max(a.length, b.length);
  return len === 0 ? 0 : 1 - editDistance(a, b) / len;
}

// 닮은 정도 (0~1). 앞뒤에 다른 말이 붙어도 목표 말 부분만 찾아 비교합니다.
// "네 안녕하세요" → 1, "안녕하새요" → 0.8, "감사합니다" vs "안녕하세요" → 0
export function similarity(heard, phrase) {
  const h = normalize(heard);
  const p = normalize(phrase);
  if (!h || !p) return 0;
  if (h.includes(p)) return 1;
  let best = score(h, p);
  for (let len = Math.max(1, p.length - 1); len <= p.length + 1; len++) {
    for (let i = 0; i + len <= h.length; i++) {
      best = Math.max(best, score(h.slice(i, i + len), p));
    }
  }
  return Math.round(best * 100) / 100;
}
