import {
  AssistantHttpReq,
  AssistantHttpRes,
  handleAssistantStatus,
} from '../../server/assistantProviders.ts';

export default async function handler(req: AssistantHttpReq, res: AssistantHttpRes) {
  await handleAssistantStatus(req, res);
}
