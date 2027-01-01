import {
  AssistantHttpReq,
  AssistantHttpRes,
  handleAssistantAgentStep,
} from '../../../server/assistantProviders.ts';

export default async function handler(req: AssistantHttpReq, res: AssistantHttpRes) {
  await handleAssistantAgentStep(req, res);
}
