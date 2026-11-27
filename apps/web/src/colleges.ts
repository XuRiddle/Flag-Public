export const colleges = ['第一书院', '第二书院', '第三书院', '第四书院', '第五书院', '第六书院'];
export interface CollegeRequest {
  id: string; userId: string; displayName: string; username: string;
  previousCollege: string | null; requestedCollege: string; currentCollege: string | null;
  reason: string; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  reviewNote: string | null; reviewedByName: string | null; createdAt: string; stale: boolean;
}
export const collegeRequestLabels = { PENDING: '待审核', APPROVED: '已通过', REJECTED: '未通过', CANCELLED: '已撤回' };
