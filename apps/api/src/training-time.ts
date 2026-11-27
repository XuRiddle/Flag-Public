import { BadRequestException } from '@nestjs/common';
import { validTrainingTime } from './training-policy';

export function sessionTimeRange(date: string, start: string, end: string | undefined | null, required: boolean) {
  if (!validTrainingTime(start)) throw new BadRequestException('请填写正确的开始时间');
  if (!end) {
    if (required) throw new BadRequestException('请填写训练结束时间');
    return { scheduledAt: `${date}T${start}:00+08:00`, endsAt: null, endTime: null };
  }
  if (!validTrainingTime(end)) throw new BadRequestException('结束时间格式不正确');
  if (end <= start) throw new BadRequestException('结束时间须晚于开始时间，请安排在同一天内');
  return { scheduledAt: `${date}T${start}:00+08:00`, endsAt: `${date}T${end}:00+08:00`, endTime: end };
}
