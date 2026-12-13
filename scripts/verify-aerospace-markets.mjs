import { createPublicClient, http, getAddress, parseUnits, formatUnits } from 'viem';
import { base } from 'viem/chains';
import { writeFileSync } from 'node:fs';
const USDC=getAddress('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
const FACTORY=getAddress('0x9CB220581b91b0C83223012FE69688b92aD07a76');
const QUOTER=getAddress('0x1dDfeC5058180C207F55BB77D95AcDd0d8227868');
const assets={
SPCXc:['Space Exploration Technologies Corp.','0xb2000000000000000000007b9fcbd005511aCBd5'],
RKLBc:['Rocket Lab Corporation','0xb200000000000000000000e8E50CBbb9a3861a3C'],
ASTSc:['AST SpaceMobile, Inc.','0xB200000000000000000000B1a29cF17A1819288a'],
PLc:['Planet Labs PBC','0xB200000000000000000000cB6B2f4e33f0471556'],
FLYc:['Firefly Aerospace Inc.','0xB2000000000000000000004fc7a0C25178A0D633'],
AALc:['American Airlines Group Inc.','0xB2000000000000000000004FeB8D277Dd14b08Bb'],
UALc:['United Airlines Holdings, Inc.','0xb200000000000000000000Cdbf3E786FF34DBE51'],
LUVc:['Southwest Airlines Company','0xb200000000000000000000d5c0393796E92FCAB0'],
BAc:['The Boeing Company','0xB200000000000000000000Fd10D35a781efB5C2F'],
ACHRc:['Archer Aviation Inc.','0xb2000000000000000000008a494D531D88cF55d6'],
};
const factoryAbi=[{type:'function',name:'getPool',stateMutability:'view',inputs:[{type:'address'},{type:'address'},{type:'int24'}],outputs:[{type:'address'}]}];
const poolAbi=[{type:'function',name:'liquidity',stateMutability:'view',inputs:[],outputs:[{type:'uint128'}]},{type:'function',name:'slot0',stateMutability:'view',inputs:[],outputs:[{type:'uint160'},{type:'int24'},{type:'uint16'},{type:'uint16'},{type:'uint16'},{type:'bool'}]},{type:'function',name:'token0',stateMutability:'view',inputs:[],outputs:[{type:'address'}]},{type:'function',name:'token1',stateMutability:'view',inputs:[],outputs:[{type:'address'}]},{type:'function',name:'tickSpacing',stateMutability:'view',inputs:[],outputs:[{type:'int24'}]}];
const erc20Abi=[{type:'function',name:'symbol',stateMutability:'view',inputs:[],outputs:[{type:'string'}]},{type:'function',name:'name',stateMutability:'view',inputs:[],outputs:[{type:'string'}]},{type:'function',name:'decimals',stateMutability:'view',inputs:[],outputs:[{type:'uint8'}]}];
const quoterAbi=[{type:'function',name:'quoteExactInputSingleV3',stateMutability:'nonpayable',inputs:[{type:'address'},{type:'address'},{type:'uint256'},{type:'uint160'}],outputs:[{type:'uint256'},{type:'uint160'},{type:'uint32'}]},{type:'function',name:'quoteExactOutputSingleV3',stateMutability:'nonpayable',inputs:[{type:'address'},{type:'address'},{type:'uint256'},{type:'uint160'}],outputs:[{type:'uint256'},{type:'uint160'},{type:'uint32'}]}];
const client=createPublicClient({chain:base,transport:http('https://base-rpc.publicnode.com',{timeout:12000})});
const out={checkedAt:new Date().toISOString(),chainId:await client.getChainId(),source:'official Coinbase tokenized-stocks catalogue plus direct Base factory/pool/token/quoter eth_call verification',assets:{}};
const block=await client.getBlockNumber();out.block=block.toString();
for(const [symbol,[expectedName,addr]] of Object.entries(assets)){
 const token=getAddress(addr.toLowerCase());const row={name:expectedName,tokenAddress:token};
 try{
  const [pool,chainSymbol,chainName,decimals]=await Promise.all([
   client.readContract({address:FACTORY,abi:factoryAbi,functionName:'getPool',args:[USDC,token,10],blockNumber:block}),
   client.readContract({address:token,abi:erc20Abi,functionName:'symbol',blockNumber:block}),
   client.readContract({address:token,abi:erc20Abi,functionName:'name',blockNumber:block}).catch(()=>null),
   client.readContract({address:token,abi:erc20Abi,functionName:'decimals',blockNumber:block}),
  ]);
  row.chainSymbol=chainSymbol;row.chainName=chainName;row.decimals=Number(decimals);row.poolAddress=pool;
  if(/^0x0{40}$/i.test(pool)){row.marketStatus='no factory pool at tickSpacing 10';out.assets[symbol]=row;continue}
  const [liquidity,slot0,token0,token1,tickSpacing]=await client.multicall({contracts:[{address:pool,abi:poolAbi,functionName:'liquidity'},{address:pool,abi:poolAbi,functionName:'slot0'},{address:pool,abi:poolAbi,functionName:'token0'},{address:pool,abi:poolAbi,functionName:'token1'},{address:pool,abi:poolAbi,functionName:'tickSpacing'}],blockNumber:block,allowFailure:false});
  row.liquidity=liquidity.toString();row.unlocked=slot0[5];row.poolToken0=token0;row.poolToken1=token1;row.tickSpacing=Number(tickSpacing);
  const amount=parseUnits('1',8);
  try { const sell=await client.readContract({address:QUOTER,abi:quoterAbi,functionName:'quoteExactInputSingleV3',args:[pool,token,amount,0n],blockNumber:block}); row.sell1Usdc=formatUnits(sell[0],6); row.sellTicksCrossed=Number(sell[2]); } catch(e){row.sellError=(e.shortMessage||e.message||'sell quote failed').slice(0,180)}
  try { const buy=await client.readContract({address:QUOTER,abi:quoterAbi,functionName:'quoteExactOutputSingleV3',args:[pool,USDC,amount,0n],blockNumber:block}); row.buy1Usdc=formatUnits(buy[0],6); row.buyTicksCrossed=Number(buy[2]); } catch(e){row.buyError=(e.shortMessage||e.message||'buy quote failed').slice(0,180)}
  row.marketStatus=row.sell1Usdc&&row.buy1Usdc?'two-way 1-token quote succeeded at pinned block':'watch only; complete two-way 1-token quote unavailable';
 }catch(e){row.marketStatus='verification failed';row.error=(e.shortMessage||e.message||'failed').slice(0,240)}
 out.assets[symbol]=row;
}
writeFileSync('evidence/aerospace-market-verification.json',JSON.stringify(out,null,2));
console.log(JSON.stringify(out,null,2));
