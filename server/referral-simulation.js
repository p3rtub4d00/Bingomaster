// Feature flag for fictitious referral testing, scoped to the existing installation record.
export const referralSimulationEnabled = bingo => bingo?.referralSimulation === true;
export function setReferralSimulation(bingo, action) {
  if (!['referralSimulationOn','referralSimulationOff'].includes(action)) throw new Error('Ação de simulação inválida.');
  bingo.referralSimulation = action === 'referralSimulationOn';
}
