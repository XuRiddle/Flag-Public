const testAccountLabels: Record<string, string> = {
  reserve001: '预备役队员001',
  captain001: '分队长001',
  saber001: '刀手001',
  logistics001: '后勤组队员001',
  logisticslead001: '后勤组组长001',
  publicity001: '活动宣教组队员001',
  visitor001: '参观者001',
  command001: '主席团001',
  member001: '分队长001',
  leader001: '刀手001',
  admin001: '主席团001',
};

/** 测试账号在界面中使用职位化中文名称；真实学号账号仍显示原学号。 */
export function displayAccountId(username: string) {
  return testAccountLabels[username] ?? username;
}

export function displayAccountText(value: string) {
  return Object.entries(testAccountLabels).reduce(
    (result, [username, label]) => result.replaceAll(username, label),
    value,
  );
}
