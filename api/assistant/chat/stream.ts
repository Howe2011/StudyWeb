import {
  AssistantHttpReq,
  AssistantHttpRes,
  handleAssistantChatStream,
} from '../../../server/assistantProviders.ts';

export default async function handler(req: AssistantHttpReq, res: AssistantHttpRes) {
  await handleAssistantChatStream(req, res);
}
