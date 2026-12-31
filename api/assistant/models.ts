import {
  AssistantHttpReq,
  AssistantHttpRes,
  handleAssistantModels,
} from '../../server/assistantProviders.ts';

export default async function handler(req: AssistantHttpReq, res: AssistantHttpRes) {
  await handleAssistantModels(req, res);
}
