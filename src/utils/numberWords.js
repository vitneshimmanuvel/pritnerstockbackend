const DIGIT_WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];

/**
 * Converts an Aadhaar / ID digit sequence into readable words (e.g. "2345 6789 0123" -> "Two Three Four Five - Six Seven Eight Nine - Zero One Two Three")
 */
function digitsToWords(input) {
  const digits = String(input || '').replace(/\D/g, '');
  if (!digits) return '';
  const groups = [];
  for (let i = 0; i < digits.length; i += 4) {
    const chunk = digits.slice(i, i + 4);
    groups.push(chunk.split('').map((d) => DIGIT_WORDS[Number(d)]).join(' '));
  }
  return groups.join(' - ');
}

module.exports = { digitsToWords };
