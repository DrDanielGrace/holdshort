/** Independent public Base Sepolia verification of the approved practice journey.
 * Uses only public RPC reads; no keys and no writes. */
import { writeFileSync } from 'node:fs';
import { createPublicClient, http, parseEventLogs } from 'viem';
import { baseSepolia } from 'viem/chains';
import { EXPECTED_SUFFIX } from '../src/lib/builderCode.ts';
import { ERC20_MIN_ABI, PRACTICE_ABI } from '../src/lib/testnetAbi.ts';

const client=createPublicClient({chain:baseSepolia,transport:http('https://sepolia.base.org',{timeout:15000})});
const contract='0x96E710Ac51F2f7F87CE3f1352A9aafdC0c14b306';
const usdc='0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const deployer='0x4cbA65db5fDe100a57115d1c09b1978505310388';
const buyer='0x3eaAf4A65fdBC664bAcbe7848Cb884bB2aBF5F93';
const txs={
 deployment:'0x42899e33a8ff173bb75533a71e13cb468560f08b94441d8da120a6905649e18f',
 reserve:'0x770e92ad9d6c1e869df64989d058194f7552e27f9423f14491deb19c469f7a20',
 approval:'0xbad27b24f2294b8d86356503249a6294621626b4565fb9c373cb185ae71918cf',
 buy:'0x2f1651a3b6f5d6fc99287abe09dc6faf5c009b84a08e2c40dbc8918478752bfa',
 sell:'0x0ac3ea9c9b0db19b99d90c58a04dace4e519967868c7de494aab418acd8a0e11'
};
const expected={reserve:10000000n,buy:1447292n,sell:1446833n,buyOrder:'0x02d8889f69d196360c1e3cc7f0302f938940c70a9f159a8a582ea0420b4a64c9',sellOrder:'0x93739464c77d63f523053e26e365474d85c4f2b002d62a676477f8d743de8e01'};
const erc20Events=[{type:'event',name:'Transfer',inputs:[{name:'from',type:'address',indexed:true},{name:'to',type:'address',indexed:true},{name:'value',type:'uint256',indexed:false}]},{type:'event',name:'Approval',inputs:[{name:'owner',type:'address',indexed:true},{name:'spender',type:'address',indexed:true},{name:'value',type:'uint256',indexed:false}]}];
function suffixInfo(input){const lower=input.toLowerCase(),suffix=EXPECTED_SUFFIX.slice(2);return {occurrences:lower.split(suffix).length-1,endsWith:lower.endsWith(suffix)}}
async function txrow(hash){const [tx,receipt]=await Promise.all([client.getTransaction({hash}),client.getTransactionReceipt({hash})]);return {tx,receipt,suffix:suffixInfo(tx.input??'0x')}}
const rows={};for(const [k,h] of Object.entries(txs)) rows[k]=await txrow(h);
function logs(receipt){return parseEventLogs({abi:[...erc20Events,...PRACTICE_ABI],logs:receipt.logs})}
const reserveLogs=logs(rows.reserve.receipt),approvalLogs=logs(rows.approval.receipt),buyLogs=logs(rows.buy.receipt),sellLogs=logs(rows.sell.receipt);
const findTransfer=(logs,from,to,value)=>logs.find(x=>x.eventName==='Transfer'&&x.args.from.toLowerCase()===from.toLowerCase()&&x.args.to.toLowerCase()===to.toLowerCase()&&x.args.value===value);
const findTrade=(logs,order,side,amount)=>logs.find(x=>x.eventName==='TradeExecuted'&&x.args.orderId.toLowerCase()===order.toLowerCase()&&x.args.side===side&&x.args.usdcAmount===amount);
const approvalEvent=approvalLogs.find(x=>x.eventName==='Approval'&&x.args.owner.toLowerCase()===buyer.toLowerCase()&&x.args.spender.toLowerCase()===contract.toLowerCase()&&x.args.value===expected.buy);
const [code,reserveSurplus,totalOpenPrincipal,position,allowance,buyerBalance,chainId]=await Promise.all([
 client.getCode({address:contract}),
 client.readContract({address:contract,abi:PRACTICE_ABI,functionName:'reserveSurplus'}),
 client.readContract({address:contract,abi:PRACTICE_ABI,functionName:'totalOpenPrincipal'}),
 client.readContract({address:contract,abi:PRACTICE_ABI,functionName:'positions',args:[buyer,'0x91f90623467e48efe196c2c2896e69bf9f35f1f2836b387fa1fdd9f2ea0d44e5']}),
 client.readContract({address:usdc,abi:ERC20_MIN_ABI,functionName:'allowance',args:[buyer,contract]}),
 client.readContract({address:usdc,abi:ERC20_MIN_ABI,functionName:'balanceOf',args:[buyer]}),
 client.getChainId()
]);
const checks={
 chainIs84532:chainId===84532,
 allReceiptsSuccessful:Object.values(rows).every(r=>r.receipt.status==='success'),
 deploymentAddressExact:rows.deployment.receipt.contractAddress?.toLowerCase()===contract.toLowerCase(),
 deploymentSignerExact:rows.deployment.tx.from.toLowerCase()===deployer.toLowerCase(),
 builderSuffixExactlyOnceEveryTransaction:Object.values(rows).every(r=>r.suffix.occurrences===1&&r.suffix.endsWith),
 reserveTransferExact:Boolean(findTransfer(reserveLogs,deployer,contract,expected.reserve)),
 approvalExact:Boolean(approvalEvent),
 buyEventAndTransferExact:Boolean(findTrade(buyLogs,expected.buyOrder,1,expected.buy))&&Boolean(findTransfer(buyLogs,buyer,contract,expected.buy)),
 sellEventAndTransferExact:Boolean(findTrade(sellLogs,expected.sellOrder,2,expected.sell))&&Boolean(findTransfer(sellLogs,contract,buyer,expected.sell)),
 finalAllowanceZero:allowance===0n,
 finalPositionClosed:position[0]===0n&&position[1]===0n,
 finalOpenPrincipalZero:totalOpenPrincipal===0n,
 finalReserveAtLeastRequired:reserveSurplus>=10000000n,
 contractCodePresent:Boolean(code&&code!=='0x')
};
const evidence={generatedAt:new Date().toISOString(),mode:'independent public RPC read-only verification',chainId,contract,transactions:Object.fromEntries(Object.entries(rows).map(([k,r])=>[k,{hash:txs[k],from:r.tx.from,to:r.tx.to??null,blockNumber:r.receipt.blockNumber.toString(),status:r.receipt.status,gasUsed:r.receipt.gasUsed.toString(),builderSuffix:r.suffix,explorer:`https://sepolia.basescan.org/tx/${txs[k]}`}])),amounts:{reserveRaw:expected.reserve.toString(),approvalRaw:expected.buy.toString(),buyRaw:expected.buy.toString(),sellRaw:expected.sell.toString(),practiceSpreadCostRaw:(expected.buy-expected.sell).toString()},final:{reserveSurplusRaw:reserveSurplus.toString(),totalOpenPrincipalRaw:totalOpenPrincipal.toString(),buyerUsdcRaw:buyerBalance.toString(),allowanceRaw:allowance.toString(),positionQuantityRaw:position[0].toString(),positionPrincipalRaw:position[1].toString()},checks,allPassed:Object.values(checks).every(Boolean)};
writeFileSync('evidence/sepolia-public-journey-independent-verification.json',JSON.stringify(evidence,null,2));
console.log(JSON.stringify(evidence,null,2));
if(!evidence.allPassed)process.exit(1);
