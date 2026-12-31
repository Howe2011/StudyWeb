import {
  AssistantHttpReq,
  AssistantHttpRes,
  handleAssistantUsage,
} from '../../server/assistantProviders.ts';

export default async function handler(req: AssistantHttpReq, res: AssistantHttpRes) {
  await handleAssistantUsage(req, res);
}
