import { useEffect, useState, type ChangeEvent } from "react";
import { DiscordSDK } from "@discord/embedded-app-sdk";
import { catalog, dishes, dishUnlockLevels, guestNames, itemEmoji, ingredientCatalog, recipeIngredients, dishSalePrices } from "./game/catalog";
import { addItem, canPlaceItem, expireGuests, findFirstEmptyTile, findOpenSeat, getSeatCount, getRoomSize, moveItem, nextLevelForServed, tickCooking } from "./game/logic";
import { createSaveBackup, loadSave, parseSaveBackup, persistSave } from "./game/persistence";
import { calculateGuestReward } from "./game/rewards";
import type { Guest, Kind, Save } from "./game/types";

type DiscordFriend = { id: string; username: string; global_name?: string | null; avatar?: string | null };
type FriendInvitation = { id: string; role: "chef" | "waiter"; status?: string; inviterName?: string; inviteeName?: string; inviteeDiscordId?: string };
import { Armchair, ChefHat, Coins, DoorOpen, Grid3X3, Home, Minus, MousePointer2, Plus, CalendarDays, ShoppingBag, Sparkles, Store, Trash2, Trophy, Users, Wallet, Pause, Play } from "lucide-react";

export default function App(){
 const [save,setSave]=useState<Save>(loadSave);
 const [edit,setEdit]=useState(false);
 const [selected,setSelected]=useState<number|null>(null);
 const [tab,setTab]=useState<"furniture"|"decor">("furniture");
 const [notice,setNotice]=useState("Welcome, Chef! Your first guests will arrive soon.");
 const [guests,setGuests]=useState<Guest[]>([]);
 const [clock,setClock]=useState(0);
 const dailySpecialDish=dishes[(new Date().getDate()-1)%dishes.length];
 const ambience=save.items.filter(item=>item.kind==="plant"||item.kind==="decor").length;
 const [isPaused,setIsPaused]=useState(false);
 const [name,setName]=useState(save.restaurantName);
 const [renaming,setRenaming]=useState(false);
 const [showStaff,setShowStaff]=useState(false);
 const [showKitchen,setShowKitchen]=useState(false);
 const [showFriends,setShowFriends]=useState(false);
 const [showAchievements,setShowAchievements]=useState(false);
 const [showMissions,setShowMissions]=useState(false);
 const [showGuide,setShowGuide]=useState(false);
 const [showInventory,setShowInventory]=useState(false);
 const [discordUser,setDiscordUser]=useState<{name:string;image?:string|null}|null>(null);
 const [discordFriends,setDiscordFriends]=useState<DiscordFriend[]>([]);
 const [friendsLoading,setFriendsLoading]=useState(false);
 const [incomingInvitations,setIncomingInvitations]=useState<FriendInvitation[]>([]);
 const [outgoingInvitations,setOutgoingInvitations]=useState<FriendInvitation[]>([]);
 const [inviteBusy,setInviteBusy]=useState<string|null>(null);
 const [authBusy,setAuthBusy]=useState(false);
 const [activityBusy,setActivityBusy]=useState(false);
 const [authMessage,setAuthMessage]=useState("");
 const [cloudReady,setCloudReady]=useState(false);
 const [cloudSaveEnabled,setCloudSaveEnabled]=useState(false);
 useEffect(()=>{
  let active=true;
  async function restoreCloudSave(){
   try{
    const sessionResponse=await fetch("/api/me",{credentials:"same-origin",cache:"no-store"});
    if(!active)return;
    if(sessionResponse.status===401){setDiscordUser(null);setCloudReady(true);return;}
    if(!sessionResponse.ok)throw new Error("Could not check your Barracks login.");
    const sessionData=await sessionResponse.json();
    if(!sessionData?.authenticated||!sessionData?.user){setDiscordUser(null);setCloudReady(true);return;}
    setDiscordUser({name:sessionData.user.displayName});
     await refreshFriendInvitations();
    const cloudResponse=await fetch("/api/restaurant-city/save",{credentials:"same-origin",cache:"no-store"});
    if(!cloudResponse.ok)throw new Error("Your cloud save could not be loaded. Local play is still available.");
    const cloudData=await cloudResponse.json();
    if(!active)return;
    if(cloudData.save){
     const restored=parseSaveBackup(JSON.stringify({format:"barracks-restaurant-city-save",version:1,save:cloudData.save}));
     if(!restored)throw new Error("Your cloud save could not be read safely. Your local save was kept.");
     setSave(restored);
     persistSave(restored);
    }else{
     const upload=await fetch("/api/restaurant-city/save",{method:"PUT",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({save:loadSave()})});
     if(!upload.ok)throw new Error("Your first cloud save could not be created.");
    }
    if(active){setCloudSaveEnabled(true);setCloudReady(true);setAuthMessage("Restaurant progress is connected to your Barracks account.");}
   }catch(error){
    if(active){setAuthMessage(error instanceof Error?error.message:"Cloud saves are unavailable. Local play is still available.");setCloudReady(true);}
   }
  }
  restoreCloudSave();
  return()=>{active=false;};
 },[]);
 async function refreshFriendInvitations(){
  const response=await fetch("/api/restaurant-city/invitations",{credentials:"same-origin",cache:"no-store"});
  if(!response.ok)return;
  const data=await response.json();
  setIncomingInvitations(Array.isArray(data.incoming)?data.incoming:[]);
  setOutgoingInvitations(Array.isArray(data.outgoing)?data.outgoing:[]);
 }
 async function sendFriendInvitation(friend:DiscordFriend,role:"chef"|"waiter"){
  if(inviteBusy)return;
  setInviteBusy(friend.id);
  try{
   const response=await fetch("/api/restaurant-city/invitations",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({inviteeDiscordId:friend.id,role})});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||"Could not send this invitation.");
   await refreshFriendInvitations();
   setAuthMessage("Invitation sent to "+(friend.global_name||friend.username)+". No bCash was charged.");
  }catch(error){setAuthMessage(error instanceof Error?error.message:"Could not send this invitation.");}
  finally{setInviteBusy(null);}
 }
 async function respondToFriendInvitation(id:string,responseType:"accepted"|"declined"){
  if(inviteBusy)return;
  setInviteBusy(id);
  try{
   const response=await fetch("/api/restaurant-city/invitations/"+encodeURIComponent(id)+"/respond",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({response:responseType})});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||"Could not update this invitation.");
   await refreshFriendInvitations();
   setAuthMessage(responseType==="accepted"?"Invitation accepted. No staff was hired and no bCash was charged.":"Invitation declined.");
  }catch(error){setAuthMessage(error instanceof Error?error.message:"Could not update this invitation.");}
  finally{setInviteBusy(null);}
 }
 function connectDiscord(){if(authBusy)return;setAuthBusy(true);setAuthMessage("");window.location.assign("/auth/discord?returnTo=%2Frestaurant-city%2F");}
 async function connectDiscordActivity(){
  if(activityBusy)return;
  setActivityBusy(true);setAuthMessage("");
  try{
   const configResponse=await fetch("/api/activity/config",{credentials:"same-origin",cache:"no-store"});
   if(!configResponse.ok)throw new Error("Discord Activity is not configured on the game server yet.");
   const config=await configResponse.json();
   if(!config.clientId)throw new Error("Discord application ID is missing.");
   const sdk=new DiscordSDK(config.clientId);
   await sdk.ready();
   const {code}=await sdk.commands.authorize({
    client_id:config.clientId,
    response_type:"code",
    state:crypto.randomUUID(),
    prompt:"none",
    scope:["identify","relationships.read"]
   });
   const tokenResponse=await fetch("/api/activity/token",{
    method:"POST",credentials:"same-origin",
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({code})
   });
   if(!tokenResponse.ok)throw new Error("Discord could not authorize this Activity. Please reopen it and try again.");
   const tokenData=await tokenResponse.json();
   if(!tokenData.access_token)throw new Error("Discord did not return an Activity access token.");
   await sdk.commands.authenticate({access_token:tokenData.access_token});
   setFriendsLoading(true);
   const relationshipData=await sdk.commands.getRelationships();
   const verifiedFriends=(relationshipData.relationships||[])
    .filter((relationship:any)=>relationship.type===1&&relationship.user&&!relationship.user.bot)
    .map((relationship:any)=>({id:String(relationship.user.id),username:String(relationship.user.username||"Discord user"),global_name:relationship.user.global_name??null,avatar:relationship.user.avatar??null}));
   const sessionResponse=await fetch("/api/activity/session",{
    method:"POST",credentials:"same-origin",
    headers:{Authorization:"Bearer "+tokenData.access_token}
   });
   if(!sessionResponse.ok){
    const detail=await sessionResponse.json().catch(()=>({}));
    throw new Error(detail.error||"Could not connect this Discord account to your Barracks profile.");
   }
   const sessionData=await sessionResponse.json();
   const cloudResponse=await fetch("/api/restaurant-city/save",{credentials:"same-origin",cache:"no-store"});
   if(!cloudResponse.ok)throw new Error("Discord connected, but your cloud save could not be loaded. Your browser save is safe.");
   const cloudData=await cloudResponse.json();
   if(cloudData.save){
    const restored=parseSaveBackup(JSON.stringify({format:"barracks-restaurant-city-save",version:1,save:cloudData.save}));
    if(!restored)throw new Error("Your cloud save could not be read safely. Your local save was kept.");
    setSave(restored);persistSave(restored);
   }else{
    const upload=await fetch("/api/restaurant-city/save",{method:"PUT",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({save:loadSave()})});
    if(!upload.ok)throw new Error("Your first cloud save could not be created.");
   }
   setDiscordUser({name:sessionData.user.displayName});
    await refreshFriendInvitations();
   setDiscordFriends(verifiedFriends);
   setCloudSaveEnabled(true);setCloudReady(true);
   setAuthMessage("Discord connected. "+verifiedFriends.length+" Discord friends loaded.");
   setFriendsLoading(false);setActivityBusy(false);
  }catch(error){
   setAuthMessage(error instanceof Error?error.message:"Could not connect to Discord Activity. Open the game inside Discord and try again.");
   setActivityBusy(false);setFriendsLoading(false);
  }
 }
 async function disconnectDiscord(){try{const response=await fetch("/auth/logout",{method:"POST",credentials:"same-origin"});if(!response.ok)throw new Error("Sign out failed.");setDiscordUser(null);setDiscordFriends([]);setCloudSaveEnabled(false);setAuthMessage("You have signed out of Barracks. This browser will keep its local save.");}catch{setAuthMessage("Could not sign out. Please try again.");}}
 useEffect(()=>{persistSave(save);},[save]);
 useEffect(()=>{
  if(!cloudReady||!cloudSaveEnabled)return;
  const timer=window.setTimeout(async()=>{
   try{
    const response=await fetch("/api/restaurant-city/save",{method:"PUT",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({save})});
    if(!response.ok)throw new Error("Cloud save sync failed.");
   }catch{setAuthMessage("Cloud save sync failed. Your progress is still saved on this browser.");}
  },900);
  return()=>window.clearTimeout(timer);
 },[save,cloudReady,cloudSaveEnabled]);
 useEffect(()=>{
  const timer=window.setInterval(()=>{if(!isPaused&&cloudReady)setClock(v=>v+1);},1000);
  return()=>window.clearInterval(timer);
 },[isPaused,cloudReady]);
 useEffect(()=>{
  if(!cloudReady||isPaused)return;
  const rushHour=clock>0&&clock%120<30;
  const arrivalInterval=rushHour?9:18;
  if(clock===0||clock%arrivalInterval!==0)return;
  const availableDishes=dishes.filter(dish=>save.level>=(dishUnlockLevels[dish] ?? 1) && save.menu.includes(dish) && Object.entries(recipeIngredients[dish]).every(([ingredient,amount])=>(save.ingredients[ingredient] ?? 0)>=amount));
  if(!availableDishes.length){setNotice(save.menu.length ? "You are out of ingredients for your menu. Restock in the Kitchen." : "Your menu is empty. Open Kitchen to add dishes.");return;}
  const seat=findOpenSeat(save.items,guests);
  if(!seat)return;
  const cookDuration=Math.max(2,10-save.staff.chefs*2-save.kitchenLevel);
  const roll=Math.random();
  const customerType=roll<0.2?"vip":roll<0.47?"family":roll<0.74?"foodie":"regular";
  const vip=customerType==="vip";
  const basePatience=customerType==="family"?125:customerType==="vip"?130:100;
  const guest:Guest={id:Date.now(),name:guestNames[Math.floor(Math.random()*guestNames.length)],patience:Math.min(180,basePatience+ambience*10),order:availableDishes[Math.floor(Math.random()*availableDishes.length)],seatX:seat.x,seatY:seat.y,cookingSeconds:cookDuration,cookDuration,vip,customerType};
  setSave(s=>({...s,ingredients:{...s.ingredients,...Object.fromEntries(Object.entries(recipeIngredients[guest.order]).map(([ingredient,amount])=>[ingredient,(s.ingredients[ingredient] ?? 0)-amount]))},visitors:s.visitors+1}));
  setGuests(current=>current.length>=getSeatCount(save.items)?current:[...current,guest]);
  setNotice((vip?"⭐ VIP guest ":"")+guest.name+" just arrived and would like "+guest.order.toLowerCase()+(vip?". Serve this special customer for a bonus!":"."));
 },[clock,guests.length,save.items,save.menu,save.ingredients,save.level,save.staff.chefs,save.kitchenLevel,ambience,cloudReady,isPaused]);
 useEffect(()=>{
  if(isPaused||!guests.length)return;
  const decay=window.setInterval(()=>setGuests(current=>{const updated=expireGuests(current);const left=current.length-updated.length;if(left>0)setNotice(left===1?"A guest left because their patience ran out. Serve orders sooner to keep customers happy.":left+" guests left because their patience ran out. Try hiring more waiters or upgrading your kitchen.");return updated;}),3000);
  return()=>window.clearInterval(decay);
 },[guests.length,isPaused]);
 useEffect(()=>{if(guests.length)setGuests(current=>tickCooking(current));},[clock]);
 useEffect(()=>{
  if(clock===0||clock%3!==0||save.staff.waiters<1)return;
  const ready=guests.filter(guest=>guest.cookingSeconds===0).slice(0,save.staff.waiters);
  if(!ready.length)return;
  const servedIds=new Set(ready.map(guest=>guest.id));
  let streak=save.serviceStreak;
  const reward=ready.reduce((total,guest)=>{
   const result=calculateGuestReward(guest,{dishPrice:dishSalePrices[guest.order] ?? 120,waiters:save.staff.waiters,currentStreak:streak,rushHour:clock>0&&clock%120<30,dailySpecialDish});
   streak=result.nextStreak;
   return total+result.total;
  },0);
  setGuests(current=>current.filter(guest=>!servedIds.has(guest.id)));
  setSave(current=>{
   const served=current.served+ready.length;
   return {...current,coins:current.coins+reward,served,serviceStreak:streak,bestServiceStreak:Math.max(current.bestServiceStreak,streak),ratingPoints:current.ratingPoints+ready.reduce((total,guest)=>total+(guest.patience>=80?5:guest.patience>=60?4:guest.patience>=40?3:guest.patience>=20?2:1),0),level:nextLevelForServed(served)};
  });
  setNotice(ready.length===1
   ? "Your waiter served "+ready[0].name+". The team earned "+reward+" restaurant coins!"
   : "Your waiters served "+ready.length+" guests. The team earned "+reward+" restaurant coins!");
 },[clock,guests,save.staff.waiters,save.serviceStreak,dailySpecialDish]);
 const visible=catalog.filter(i=>tab==="furniture"?["table","chair","counter"].includes(i.kind):["plant","decor"].includes(i.kind));
 const achievements=[
  {name:"First Steps",detail:"Welcome your first visitor",icon:"👋",value:save.visitors,target:1,reward:200},
  {name:"Popular Place",detail:"Welcome 10 visitors",icon:"🏡",value:save.visitors,target:10,reward:350},
  {name:"Neighborhood Favorite",detail:"Serve 10 orders",icon:"🍽️",value:save.served,target:10,reward:500},
  {name:"Busy Restaurant",detail:"Serve 50 orders",icon:"⭐",value:save.served,target:50,reward:1000},
  {name:"Growing Team",detail:"Hire at least one waiter",icon:"🧑🏻‍🍳",value:save.staff.waiters,target:1,reward:300},
  {name:"Room to Grow",detail:"Set up 5 guest seats",icon:"🪑",value:getSeatCount(save.items),target:5,reward:600},
  {name:"Rising Star",detail:"Reach restaurant level 5",icon:"🏆",value:save.level,target:5,reward:1500}
 ];
 const unlockedAchievements=achievements.filter(a=>a.value>=a.target).length;
 const ratingAverage=save.served?save.ratingPoints/save.served:0;
 const reputationTitle=!save.served?"Awaiting reviews":ratingAverage>=4.7?"Five-Star Favorite":ratingAverage>=4.2?"Local Favorite":ratingAverage>=3.5?"Popular Spot":ratingAverage>=2.5?"Getting Noticed":"Needs Improvement";
 function claimAchievement(name:string){const award=achievements.find(a=>a.name===name);if(!award||award.value<award.target||save.claimedAchievementIds.includes(name))return;setSave(s=>({...s,coins:s.coins+award.reward,claimedAchievementIds:[...s.claimedAchievementIds,name]}));setNotice("Award claimed! "+award.name+" earned "+award.reward+" restaurant coins.");}
 const missions=[
  {id:"serve-five",name:"First service rush",detail:"Serve 5 customers",progress:save.served,target:5,reward:400},
  {id:"welcome-ten",name:"A popular place",detail:"Welcome 10 visitors",progress:save.visitors,target:10,reward:350},
  {id:"green-corner",name:"Make it welcoming",detail:"Place 3 plants or decorations",progress:save.items.filter(item=>item.kind==="plant"||item.kind==="decor").length,target:3,reward:500}
 ];
 const completedMissions=missions.filter(m=>m.progress>=m.target).length;
 function claimMission(id:string){const mission=missions.find(m=>m.id===id);if(!mission||mission.progress<mission.target||save.claimedMissionIds.includes(id))return;setSave(s=>({...s,coins:s.coins+mission.reward,claimedMissionIds:[...s.claimedMissionIds,id]}));setNotice("Mission complete! You earned "+mission.reward+" restaurant coins.");}
 const seats=getSeatCount(save.items);
 const roomSize=getRoomSize(save.roomTier);
 const roomExpansionCosts=[5000,12000];
 const restaurantThemes=[{id:"classic",name:"Classic Bistro",icon:"🏡",price:0,level:1,description:"Warm wood and cozy cream walls."},{id:"garden",name:"Garden Café",icon:"🌿",price:2500,level:3,description:"Fresh green floors and leafy walls."},{id:"modern",name:"Modern Lounge",icon:"✨",price:6000,level:5,description:"Clean slate floors and cool modern walls."}];
 function unlockTheme(id:string){const theme=restaurantThemes.find(item=>item.id===id);if(!theme||save.ownedThemes.includes(id)){setSave(s=>({...s,theme:id}));return;}if(save.level<theme.level){setNotice(theme.name+" unlocks at restaurant level "+theme.level+".");return;}if(save.coins<theme.price){setNotice("You need "+theme.price.toLocaleString()+" restaurant coins for this renovation.");return;}setSave(s=>({...s,coins:s.coins-theme.price,theme:id,ownedThemes:[...s.ownedThemes,id]}));setNotice(theme.name+" renovation purchased and applied!");}
 function expandRestaurant(){const cost=roomExpansionCosts[save.roomTier];if(save.roomTier>=2)return;if(save.level<(save.roomTier===0?3:6)){setNotice("This expansion unlocks at restaurant level "+(save.roomTier===0?3:6)+".");return;}if(save.coins<cost){setNotice("You need "+cost.toLocaleString()+" restaurant coins for this expansion.");return;}setSave(s=>({...s,coins:s.coins-cost,roomTier:Math.min(2,s.roomTier+1)}));setNotice("Restaurant expanded! You have more floor space for furniture and guest seats.");}
 const todayKey=new Date().toLocaleDateString("en-CA");
 const yesterdayDate=new Date();yesterdayDate.setDate(yesterdayDate.getDate()-1);
 const yesterdayKey=yesterdayDate.toLocaleDateString("en-CA");
 const dailyRewardClaimed=save.dailyRewardDate===todayKey;
 const nextDailyStreak=save.dailyRewardDate===yesterdayKey?save.dailyRewardStreak+1:1;
 const dailyRewardAmount=Math.min(1500,500+(nextDailyStreak-1)*100);
 function claimDailyReward(){if(dailyRewardClaimed){setNotice("You have already collected today’s daily reward. Come back tomorrow!");return;}setSave(s=>({...s,coins:s.coins+dailyRewardAmount,dailyRewardDate:todayKey,dailyRewardStreak:nextDailyStreak}));setNotice("Daily reward collected! Day "+nextDailyStreak+" streak · You earned "+dailyRewardAmount+" restaurant coins.");}
 function restockAllIngredients(){const cost=ingredientCatalog.reduce((total,item)=>total+item.price*10,0);if(save.coins<cost){setNotice("You need "+cost.toLocaleString()+" restaurant coins to restock every ingredient.");return;}setSave(s=>({...s,coins:s.coins-cost,ingredients:{...s.ingredients,...Object.fromEntries(ingredientCatalog.map(item=>[item.id,(s.ingredients[item.id] ?? 0)+10]))}}));setNotice("Kitchen restocked! Added 10 units of every ingredient for "+cost+" coins.");}
 function buy(kind:Kind){
  const product=catalog.find(c=>c.kind===kind)!;
  if(save.level<product.unlockLevel){setNotice(product.name+" unlocks at restaurant level "+product.unlockLevel+". Keep serving guests!");return;}
  if(save.coins<product.price){setNotice("Not enough restaurant coins. Serve guests to earn more.");return;}
  const spot=findFirstEmptyTile(save.items,save.roomTier);
  if(!spot){setNotice("Your restaurant is full. Remove an item first.");return;}
  setSave(s=>({...s,coins:s.coins-product.price,items:addItem(s.items,s.nextId,kind,spot,s.roomTier),nextId:s.nextId+1}));
  setNotice(product.name+" added to your restaurant."+(kind==="plant"||kind==="decor"?" Your ambience improved, so new guests will be more patient!":""));
 }
 function move(x:number,y:number){
  if(!edit||selected===null)return;
  if(!canPlaceItem(save.items,x,y,selected,save.roomTier)){setNotice("That floor tile is occupied or outside the room.");return;}
  setSave(s=>({...s,items:moveItem(s.items,selected,x,y,s.roomTier)}));
 }
 function serve(guest:Guest){
  if(guest.cookingSeconds>0){setNotice(guest.name+"’s "+guest.order+" is still cooking.");return;}
  setGuests(g=>g.filter(x=>x.id!==guest.id));
  const rewardDetails=calculateGuestReward(guest,{dishPrice:dishSalePrices[guest.order] ?? 120,waiters:save.staff.waiters,currentStreak:save.serviceStreak,rushHour:clock>0&&clock%120<30,dailySpecialDish});
  const {serviceTip,comboBonus,rushBonus,specialBonus,nextStreak}=rewardDetails;
  const reward=rewardDetails.total;
  const ratingPoints=guest.patience>=80?5:guest.patience>=60?4:guest.patience>=40?3:guest.patience>=20?2:1;
  setSave(s=>({...s,coins:s.coins+reward,served:s.served+1,ratingPoints:s.ratingPoints+ratingPoints,serviceStreak:nextStreak,bestServiceStreak:Math.max(s.bestServiceStreak,nextStreak),level:nextLevelForServed(s.served+1)}));
  setNotice((guest.vip?"VIP served! Bonus included. ":guest.customerType==="foodie"?"Foodie guest left a generous tip! ":"Order served! ")+(serviceTip?"Great service earned a "+serviceTip+" coin tip! ":"") +(comboBonus?"Service streak bonus: +"+comboBonus+" coins! ":"") +(rushBonus?"Rush Hour bonus: +"+rushBonus+" coins! ":"") +(specialBonus?"Daily Special bonus: +"+specialBonus+" coins! ":"") +"You earned "+reward+" restaurant coins. (These are not bCash.)");
 }
 function serveAllReady(){
  const ready=guests.filter(guest=>guest.cookingSeconds===0);
  if(!ready.length){setNotice("No orders are ready yet. Give your chefs a little more time.");return;}
  let streak=save.serviceStreak;
  const reward=ready.reduce((total,guest)=>{
   const result=calculateGuestReward(guest,{dishPrice:dishSalePrices[guest.order] ?? 120,waiters:save.staff.waiters,currentStreak:streak,rushHour:clock>0&&clock%120<30,dailySpecialDish});
   streak=result.nextStreak;
   return total+result.total;
  },0);
  const rating=ready.reduce((total,guest)=>total+(guest.patience>=80?5:guest.patience>=60?4:guest.patience>=40?3:guest.patience>=20?2:1),0);
  const ids=new Set(ready.map(guest=>guest.id));
  setGuests(current=>current.filter(guest=>!ids.has(guest.id)));
  setSave(current=>{const served=current.served+ready.length;return {...current,coins:current.coins+reward,served,serviceStreak:streak,bestServiceStreak:Math.max(current.bestServiceStreak,streak),ratingPoints:current.ratingPoints+rating,level:nextLevelForServed(served)};});
  setNotice("Group service complete! Served "+ready.length+" guests and earned "+reward.toLocaleString()+" restaurant coins.");
 }
 function remove(){
  if(selected===null)return;
  setSave(s=>({...s,items:s.items.filter(i=>i.id!==selected)}));setSelected(null);setNotice("Furniture removed.");
 }
 function saveName(){const clean=name.trim().slice(0,28)||"The Cozy Corner";setSave(s=>({...s,restaurantName:clean}));setName(clean);setRenaming(false);setNotice("Restaurant name saved.");}
 function exportSave(){const blob=new Blob([createSaveBackup(save)],{type:"application/json"});const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download="barracks-restaurant-city-save.json";document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);setNotice("Restaurant backup downloaded. Keep it somewhere safe.");}
 function importSaveFile(event:ChangeEvent<HTMLInputElement>){const file=event.target.files?.[0];if(!file)return;const reader=new FileReader();reader.onload=()=>{const imported=parseSaveBackup(String(reader.result??""));if(!imported){setNotice("That backup file is invalid or from an unsupported version.");return;}if(!window.confirm("Restore this backup? Your current restaurant on this browser will be replaced."))return;setSave(imported);setGuests([]);setSelected(null);setEdit(false);setNotice("Restaurant backup restored successfully.");};reader.onerror=()=>setNotice("Could not read that backup file. Please try again.");reader.readAsText(file);event.target.value="";}
 const gameTime=new Date();gameTime.setHours(9,0,0,0);gameTime.setMinutes(9*60+Math.floor(clock/2));
 const time=gameTime.toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"});
 const greeting=gameTime.getHours()<12?"Good morning":gameTime.getHours()<18?"Good afternoon":"Good evening";
 const rushHour=clock>0&&clock%120<30;
 return <main className="game-shell">
  <header className="topbar"><div className="brand"><div className="brand-mark"><Store size={23}/></div><div><strong>Restaurant City</strong><span>YOUR LITTLE FOOD EMPIRE</span></div></div>
   <div className="top-stats"><div className="stat"><Coins size={17}/><b>{save.coins.toLocaleString()}</b><small>Coins</small></div><div className="stat"><Users size={17}/><b>{save.visitors}</b><small>Visitors</small></div><div className="level-pill"><Sparkles size={15}/> LEVEL {save.level}</div></div><button className="discord-auth-button" onClick={discordUser?disconnectDiscord:connectDiscord} disabled={authBusy}>{discordUser?(discordUser.image?<img src={discordUser.image} alt=""/>:<span>◎</span>):<span>◎</span>}{authBusy?"Connecting…":discordUser?discordUser.name:"Sign in with Discord"}</button><button className="pause-button" onClick={()=>{setIsPaused(v=>!v);setNotice(isPaused?"Restaurant resumed. Guests and kitchen are moving again.":"Restaurant paused. Guests, cooking, and rewards are on hold.");}} title={isPaused?"Resume restaurant":"Pause restaurant"}>{isPaused?<Play size={16}/>:<Pause size={16}/>} {isPaused?"Resume":"Pause"}</button><button className="avatar-button" title="Chef profile">👩🏻‍🍳</button></header>
  {authMessage&&<div className="auth-message" role="status">{authMessage}</div>}\n  <section className="welcome-strip"><div><span className="eyebrow">OPEN DAILY · {time}</span><h1>{greeting}, Chef!</h1><p>Welcome to your restaurant. Build it, serve guests, and grow your food empire.</p><div className="daily-special-banner">🌟 TODAY’S SPECIAL · {dailySpecialDish} · +75 bonus coins</div>{rushHour&&<div className="rush-hour-banner">⚡ RUSH HOUR · More guests are arriving! Keep your kitchen ready.</div>}</div><div className="open-status"><span className="status-dot"/> RESTAURANT OPEN</div></section>
  <section className="workspace">
   <aside className="left-panel"><div className="panel-heading"><div><span className="eyebrow">MANAGE</span><h2>Your restaurant</h2></div><Home size={20}/></div>
    <button className={edit?"mode-button active":"mode-button"} onClick={()=>{setEdit(v=>!v);setSelected(null);setNotice(edit?"Back to restaurant view.":"Edit mode on. Select furniture, then tap an empty tile to move it.");}}><Grid3X3 size={18}/>{edit?"Finish editing":"Edit restaurant"}<span>{edit?"DONE":"EDIT"}</span></button>
    <div className="expansion-panel"><div><b>🏗️ Restaurant expansion · {save.roomTier}/2</b><small>{roomSize.width} × {roomSize.height} floor tiles</small></div><button disabled={save.roomTier>=2||save.level<(save.roomTier===0?3:6)||save.coins<roomExpansionCosts[save.roomTier]} onClick={expandRestaurant}>{save.roomTier>=2?"MAX SIZE":(save.roomTier===0?"Level 3 · ":"Level 6 · ")+roomExpansionCosts[save.roomTier].toLocaleString()+" coins"}</button></div><div className="theme-panel"><b>🎨 Restaurant style</b><small>Choose a look for your restaurant.</small>{restaurantThemes.map(theme=>{const owned=save.ownedThemes.includes(theme.id);const active=save.theme===theme.id;const locked=save.level<theme.level;return <div className={"theme-option "+(active?"theme-active":"")} key={theme.id}><span>{theme.icon}</span><div><b>{theme.name}</b><small>{theme.description}</small></div><button disabled={active||(!owned&&(locked||save.coins<theme.price))} onClick={()=>unlockTheme(theme.id)}>{active?"ACTIVE":owned?"APPLY":locked?"LV "+theme.level:theme.price.toLocaleString()}</button></div>})}</div><div className="quick-actions"><button onClick={()=>setNotice("You have served "+save.served+" guests so far.")}><Home/>Overview</button><button onClick={()=>setShowKitchen(v=>!v)}><ChefHat/>Kitchen</button><button onClick={()=>setShowStaff(v=>!v)}><Users/>Staff</button><button onClick={()=>setShowFriends(v=>!v)}><Users/>Friends</button><button onClick={()=>setShowAchievements(v=>!v)}><Trophy/>Awards</button><button onClick={()=>setShowMissions(v=>!v)}><Sparkles/>Missions</button><button onClick={claimDailyReward} disabled={dailyRewardClaimed} className={dailyRewardClaimed?"daily-claimed":"daily-ready"}><CalendarDays/>Daily {dailyRewardClaimed?"Claimed":"+"+dailyRewardAmount} <small>🔥 {dailyRewardClaimed?save.dailyRewardStreak:nextDailyStreak}-day streak</small></button><button onClick={()=>setShowGuide(v=>!v)}><Sparkles/>How to play</button><button onClick={()=>setShowInventory(v=>!v)}><ShoppingBag/>Inventory</button><button onClick={exportSave}>💾 Backup save</button><label className="save-import-button">📂 Restore save<input type="file" accept="application/json,.json" onChange={importSaveFile}/></label></div>
    <div className="panel-note"><Sparkles size={17}/><p><b>Chef's tip</b><br/>Guests need tables and chairs. Your chef cooks each order before you can serve it.</p></div>
    {showInventory&&<div className="inventory-panel"><div className="guide-title"><b>🪑 Furniture inventory · {save.items.length}</b><button onClick={()=>setShowInventory(false)} aria-label="Close inventory">×</button></div>{save.items.length===0?<p>Your restaurant is empty. Buy furniture from Build & decorate.</p>:save.items.map(item=><div className="inventory-row" key={item.id}><span>{itemEmoji[item.kind]}</span><div><b>{item.kind.charAt(0).toUpperCase()+item.kind.slice(1)}</b><small>Floor tile {item.x+1}, {item.y+1}</small></div><button onClick={()=>{setEdit(true);setSelected(item.id);setNotice("Selected "+item.kind+". Tap an empty floor tile to move it, or remove it from the selection tools.");}}>Select</button></div>)}</div>}
    {showGuide&&<div className="guide-panel"><div className="guide-title"><b>📖 How to play</b><button onClick={()=>setShowGuide(false)} aria-label="Close guide">×</button></div><ol><li><b>Build your dining area</b><span>Buy a table, then place chairs beside it so guests can sit.</span></li><li><b>Prepare your kitchen</b><span>Open Kitchen, select dishes, and keep ingredients stocked.</span></li><li><b>Welcome your guests</b><span>Guests arrive when a free chair and a working menu are available.</span></li><li><b>Cook and serve</b><span>Wait for the cooking bar to finish, then serve before patience runs out.</span></li><li><b>Grow your restaurant</b><span>Spend Restaurant Coins on staff, furniture, upgrades, and room expansions.</span></li></ol><div className="guide-currency"><b>🪙 Two separate currencies</b><span>Restaurant Coins are earned in this game. bCash is reserved for future friend recruitment and is disabled until the secure Barracks-Bot connection is ready.</span></div></div>}
    {showKitchen&&<div className="kitchen-panel"><b className="staff-title">Kitchen & today’s menu</b><div className="kitchen-upgrade"><div><b>⚙️ Kitchen equipment · Level {save.kitchenLevel}/3</b><small>Each upgrade makes every new order cook 1 second faster.</small></div><button disabled={save.kitchenLevel>=3||save.coins<[1500,3000,6000][save.kitchenLevel]} onClick={()=>{const cost=[1500,3000,6000][save.kitchenLevel];if(save.kitchenLevel>=3)return;if(save.coins<cost){setNotice("You need "+cost+" restaurant coins for this kitchen upgrade.");return;}setSave(s=>({...s,coins:s.coins-cost,kitchenLevel:Math.min(3,s.kitchenLevel+1)}));setNotice("Kitchen upgraded! New orders will cook faster.");}}>{save.kitchenLevel>=3?"MAX LEVEL":"Upgrade · "+[1500,3000,6000][save.kitchenLevel]+" coins"}</button></div><div className="kitchen-summary"><span>🔥 <b>{guests.filter(g=>g.cookingSeconds>0).length}</b><small>Cooking</small></span><span>🍽️ <b>{guests.filter(g=>g.cookingSeconds===0).length}</b><small>Ready to serve</small></span><span>👩🏻‍🍳 <b>{save.staff.chefs}</b><small>Chefs on duty</small></span></div><div className="menu-list"><small>MANAGE YOUR MENU</small>{dishes.map(dish=>{const locked=save.level<(dishUnlockLevels[dish] ?? 1);return <label className={"menu-toggle "+(locked?"menu-locked":"")} key={dish}><input type="checkbox" checked={save.menu.includes(dish)} disabled={locked} onChange={e=>setSave(s=>({...s,menu:e.target.checked?[...s.menu,dish]:s.menu.filter(item=>item!==dish)}))}/><span>🍲 {dish}</span><b>{locked?"🔒 Level "+dishUnlockLevels[dish]:"+"+(dishSalePrices[dish] ?? 120)+" coins · "+(save.menu.includes(dish)?"On menu":"Hidden")}</b></label>})}</div><p>Choose which dishes customers can order. Chefs prepare selected dishes automatically.</p><div className="stock-list"><small>INGREDIENT STOCK · BUY 10 UNITS</small><button className="restock-all" onClick={restockAllIngredients}>🧺 Restock all ingredients · {ingredientCatalog.reduce((total,item)=>total+item.price*10,0)} coins</button>{ingredientCatalog.map(item=><div className="stock-row" key={item.id}><span>{item.icon} <b>{item.name}</b><small className={(save.ingredients[item.id] ?? 0)<=5?"stock-low":""}>{save.ingredients[item.id] ?? 0} in stock{(save.ingredients[item.id] ?? 0)<=5?" · LOW":""}</small></span><button onClick={()=>{const cost=item.price*10;if(save.coins<cost){setNotice("You need "+cost+" coins to restock "+item.name+".");return;}setSave(s=>({...s,coins:s.coins-cost,ingredients:{...s.ingredients,[item.id]:(s.ingredients[item.id] ?? 0)+10}}));setNotice("Restocked 10 "+item.name+".");}}>+10 · {item.price*10} coins</button></div>)}</div></div>}
    {showStaff&&<div className="staff-panel"><b className="staff-title">Your team · Regular NPC staff</b><small>Hire ordinary chefs and waiters with Restaurant Coins. Use Friends Hiring separately to recruit Discord friends with bCash.</small><div className="staff-row"><span>👩🏻‍🍳 <b>{save.staff.chefs} Chefs</b><small>Faster food preparation</small></span><button disabled={save.staff.chefs>=4} onClick={()=>{if(save.staff.chefs>=4){setNotice("Your kitchen has reached its chef limit.");return;}if(save.coins<800){setNotice("You need 800 restaurant coins to hire a chef.");return;}setSave(s=>({...s,coins:s.coins-800,staff:{...s.staff,chefs:s.staff.chefs+1}}));setNotice("New chef hired! Orders will cook faster.");}}>{save.staff.chefs>=4?"MAX CHEFS":"Hire · 800"}</button></div><div className="staff-row"><span>🧑🏻‍🍳 <b>{save.staff.waiters} Waiters</b><small>Automatically serve ready guests · +40 coins per waiter</small></span><button disabled={save.staff.waiters>=5} onClick={()=>{if(save.staff.waiters>=5){setNotice("Your restaurant has reached its waiter limit.");return;}if(save.coins<650){setNotice("You need 650 restaurant coins to hire a waiter.");return;}setSave(s=>({...s,coins:s.coins-650,staff:{...s.staff,waiters:s.staff.waiters+1}}));setNotice("New waiter hired! Service rewards increased.");}}>{save.staff.waiters>=5?"MAX WAITERS":"Hire · 650"}</button></div></div>}
    {showFriends&&<div className="friends-panel">
      <div className="friends-panel-heading"><span className="discord-mark">◎</span><div><b>Friends Hiring</b><small>Invite a Discord friend as Chef or Waiter</small></div></div>
      <div className="friends-lock"><Users size={22}/><b>{discordFriends.length} Discord friends available</b><p>{discordUser?"Connected as "+discordUser.name+".":"Open this game inside Discord and connect your account to load your friends."}</p><button onClick={connectDiscordActivity} disabled={activityBusy||friendsLoading}>{activityBusy||friendsLoading?"Loading Discord friends…":"Refresh Discord friends"}</button><button onClick={discordUser?disconnectDiscord:connectDiscord} disabled={authBusy}>{authBusy?"Connecting…":discordUser?"Sign out of Discord":"Website sign in"}</button></div>
      {discordFriends.length>0?<div className="discord-friends-list">{discordFriends.map(friend=><div className="discord-friend-row" key={friend.id}>{friend.avatar?<img src={"https://cdn.discordapp.com/avatars/"+friend.id+"/"+friend.avatar+".png?size=64"} alt=""/>:<span className="discord-friend-avatar">{(friend.global_name||friend.username).slice(0,1).toUpperCase()}</span>}<span><b>{friend.global_name||friend.username}</b><small>@{friend.username}</small></span><div className="friend-invite-actions"><button disabled={!discordUser||inviteBusy===friend.id} onClick={()=>sendFriendInvitation(friend,"chef")}>Invite Chef</button><button disabled={!discordUser||inviteBusy===friend.id} onClick={()=>sendFriendInvitation(friend,"waiter")}>Invite Waiter</button></div></div>)}</div>:<div className="friends-empty">No Discord friends loaded. Connect from inside Discord to see your friends.</div>}
      <div className="friend-invitations"><b>Incoming invitations</b>{incomingInvitations.length?incomingInvitations.map(invite=><div className="friend-invite-card" key={invite.id}><span><b>{invite.inviterName}</b><small>Invited you as {invite.role==="chef"?"Chef":"Waiter"}</small></span><div><button onClick={()=>respondToFriendInvitation(invite.id,"accepted")}>Accept</button><button onClick={()=>respondToFriendInvitation(invite.id,"declined")}>Decline</button></div></div>):<small className="friend-invite-empty">No pending invitations.</small>}
      <b>Sent invitations</b>{outgoingInvitations.length?outgoingInvitations.map(invite=><div className="friend-invite-card" key={invite.id}><span><b>{invite.inviteeName}</b><small>{invite.status==="accepted"?"Accepted":invite.status==="declined"?"Declined":"Waiting for them to accept"} · {invite.role}</small></span><strong>{(invite.status||"pending").toUpperCase()}</strong></div>):<small className="friend-invite-empty">You have not sent any invitations.</small>}</div>
      <div className="friends-rules"><div><b>🪙 bCash</b><span>No bCash is charged by sending or accepting an invitation.</span></div><div><b>🍽️ Recruitment</b><span>Actual staff recruitment and payment will be enabled only after secure server-side hiring is ready.</span></div></div>
      <small className="friends-safety">Only the Discord account named on an invitation can accept it. Invitations expire after 7 days. Accepting records consent only; it does not yet add a worker to your restaurant.</small>
     </div>}
    {showMissions&&<div className="missions-panel"><div className="achievements-heading"><div><b>Restaurant Missions</b><small>Complete goals and earn restaurant coins</small></div><span>{completedMissions}/{missions.length}</span></div>{missions.map(m=>{const done=m.progress>=m.target,claimed=save.claimedMissionIds.includes(m.id);return <div className="mission-row" key={m.id}><div className="mission-copy"><b>{m.name}</b><small>{m.detail} · {Math.min(m.progress,m.target)}/{m.target}</small><div className="achievement-progress"><span style={{width:(Math.min(m.progress,m.target)/m.target*100)+"%"}}/></div></div><button disabled={!done||claimed} onClick={()=>claimMission(m.id)}>{claimed?"Claimed":done?"Claim +"+m.reward:"+"+m.reward}</button></div>})}<small className="achievement-note">Mission rewards are restaurant coins only. Your claimed missions stay saved.</small></div>}
    {showAchievements&&<div className="achievements-panel"><div className="achievements-heading"><div><b>Restaurant Awards</b><small>Milestones on your way to the top</small></div><span>{unlockedAchievements}/{achievements.length}</span></div><div className="achievement-total"><div><span style={{width:(unlockedAchievements/achievements.length*100)+"%"}}/></div><small>{Math.round(unlockedAchievements/achievements.length*100)}% completed</small></div>{achievements.map(a=>{const done=a.value>=a.target,claimed=save.claimedAchievementIds.includes(a.name);return <div className={"achievement-row "+(done?"earned":"")} key={a.name}><span className="achievement-icon">{a.icon}</span><div><b>{a.name}</b><small>{a.detail} · Reward: {a.reward} coins</small><div className="achievement-progress"><span style={{width:(Math.min(a.value,a.target)/a.target*100)+"%"}}/></div></div>{done?<button className="award-claim" disabled={claimed} onClick={()=>claimAchievement(a.name)}>{claimed?"CLAIMED":"CLAIM +"+a.reward}</button>:<strong>{Math.min(a.value,a.target)+"/"+a.target}</strong>}</div>})}<small className="achievement-note">Awards track your restaurant progress. More challenges will be added as the game grows.</small></div>}
    <div className="mini-stats"><div><b>{save.served}</b><small>Orders served</small></div><div><b>{seats}</b><small>Guest seats</small></div><div><b>{ambience}/5</b><small>Ambience score</small></div></div><div className="streak-card"><span>🔥 Service streak</span><b>{save.serviceStreak} in a row</b><small>Best: {save.bestServiceStreak} · Quick service adds up to +250 bonus coins per guest.</small></div><small className="ambience-tip">Plants and decorations make guests more patient. Each one adds 10 patience, up to a 50-point bonus.</small>
   </aside>
   <section className="restaurant-view"><div className="view-toolbar"><div><span className="eyebrow">MY RESTAURANT</span>{renaming?<div className="rename-row"><input value={name} maxLength={28} onChange={e=>setName(e.target.value)}/><button onClick={saveName}>Save</button></div>:<h2>{save.restaurantName} <button className="rename-button" onClick={()=>{setName(save.restaurantName);setRenaming(true);}}>✎</button><span className="rating">★ {save.served?ratingAverage.toFixed(1):"New"} · {reputationTitle}</span></h2>}</div><div className="view-tools"><button title="Zoom out" onClick={()=>setNotice("Floor zoom is at 100%.")}><Minus/></button><span>100%</span><button title="Zoom in" onClick={()=>setNotice("Floor zoom is at 100%.")}><Plus/></button></div></div>
    <div className={"room-frame theme-"+save.theme}><div className="room-wall"><div className="window"><span/><span/><span/><span/></div><div className="wall-sign">{save.restaurantName.toUpperCase()}</div><div className="wall-lamp">✦</div></div>
     <div className="room-floor"><div className="floor-grid" style={{gridTemplateColumns:"repeat("+roomSize.width+", minmax(0,1fr))",gridTemplateRows:"repeat("+roomSize.height+", minmax(0,1fr))"}}>{Array.from({length:roomSize.width*roomSize.height},(_,i)=>{const x=i%roomSize.width,y=Math.floor(i/roomSize.width),item=save.items.find(it=>it.x===x&&it.y===y),guest=guests.find(g=>g.seatX===x&&g.seatY===y);return <button key={i} className={"tile "+(item?"occupied ":"")+(selected===item?.id?"chosen ":"")+(edit&&!item?"placeable":"")} onClick={()=>item?(edit?setSelected(item.id):setNotice("Turn on Edit restaurant to move furniture.")):move(x,y)} aria-label={guest?"Seat occupied by "+guest.name:item?item.kind:"Empty floor tile"}>{item&&<span className={"furniture "+item.kind}>{itemEmoji[item.kind]}</span>}{guest&&<span className="seated-guest" title={guest.name}>{guest.customerType==="vip"?"⭐":guest.customerType==="family"?"👨‍👩‍👧":guest.customerType==="foodie"?"🍜":"🙂"}</span>}</button>;})}</div><div className="room-character"><span>👩🏻‍🍳</span><small>YOU</small></div><div className="door"><DoorOpen size={24}/></div></div>
    </div><div className="room-caption"><span><span className="status-dot"/> Open for business</span><span>{save.items.length} items · {seats} seats</span><span><MousePointer2 size={14}/> {edit?"Select item → tap empty tile":"Your restaurant floor"}</span></div>
    <div className="notice"><Sparkles size={16}/>{notice}</div>
    <div className="guest-section"><div className="guest-heading"><div><span className="eyebrow">CUSTOMER SERVICE</span><h3>Guests waiting <span>{guests.length}</span></h3></div><div className="guest-heading-actions"><small>Chef prepares each order before serving</small><button className="serve-all-button" disabled={!guests.some(g=>g.cookingSeconds===0)} onClick={serveAllReady}>Serve all ready</button></div></div>
     {guests.length===0?<div className="empty-guests">☕ <span>No guests waiting right now. Make sure you have tables and chairs!</span></div>:<div className="guest-list">{guests.map(g=><div className="guest-card" key={g.id}><div className={g.vip?"guest-avatar vip-avatar":"guest-avatar"}>{g.customerType==="vip"?"⭐":g.customerType==="family"?"👨‍👩‍👧":g.customerType==="foodie"?"🍜":"🙂"}</div><div className="guest-info"><b>{g.name} {g.order===dailySpecialDish&&<span className="special-tag">TODAY’S SPECIAL</span>} {g.vip&&<span className="vip-tag">VIP</span>}{g.customerType==="family"&&<span className="customer-tag family-tag">FAMILY</span>}{g.customerType==="foodie"&&<span className="customer-tag foodie-tag">FOODIE · TIP +100</span>}</b><small>{g.cookingSeconds>0?"Chef is cooking · "+g.order:g.patience<=30?"Hurry! "+g.name+" may leave · "+g.order:"Ready to serve · "+g.order}</small>{g.cookingSeconds>0?<div className="cook-progress"><span style={{width:((g.cookDuration-g.cookingSeconds)/g.cookDuration*100)+"%"}}/></div>:<div className={"patience "+(g.patience<=30?"patience-low":g.patience<=60?"patience-warning":"")}><span style={{width:Math.min(100,g.patience/1.8)+"%"}}/></div>}</div><button disabled={g.cookingSeconds>0} onClick={()=>serve(g)}>{g.cookingSeconds>0?"Cooking…":"Serve · + "+((dishSalePrices[g.order] ?? 120)+save.staff.waiters*40+(g.vip?250:g.customerType==="foodie"?100:0)+(g.patience>=80?75:g.patience>=40?30:0)+(g.patience>=80?Math.min(250,(save.serviceStreak+1)*25):0)+(rushHour?50:0)+(g.order===dailySpecialDish?75:0))}</button></div>)}</div>}
    </div>
   </section>
   <aside className="right-panel"><div className="panel-heading"><div><span className="eyebrow">MAKE IT YOURS</span><h2>Build & decorate</h2></div><Armchair size={21}/></div>
    <div className="catalog-tabs"><button className={tab==="furniture"?"selected":""} onClick={()=>setTab("furniture")}><Armchair size={16}/>Furniture</button><button className={tab==="decor"?"selected":""} onClick={()=>setTab("decor")}><Sparkles size={16}/>Decor</button></div>
    <div className="catalog-list">{visible.map(item=><div className={"catalog-item "+(save.level<item.unlockLevel?"catalog-locked":"")} key={item.kind}><div className="catalog-icon">{item.icon}</div><div className="catalog-copy"><b>{item.name}</b><small>{save.level<item.unlockLevel?"Unlocks at Level "+item.unlockLevel:item.description}</small><span>{save.level<item.unlockLevel?"🔒 Locked":<><Coins size={13}/> {item.price}</>}</span></div><button className="add-button" disabled={save.level<item.unlockLevel} onClick={()=>buy(item.kind)} title={save.level<item.unlockLevel?"Reach level "+item.unlockLevel:"Buy for "+item.price}>{save.level<item.unlockLevel?"🔒":<Plus size={17}/>}</button></div>)}</div>
    {edit&&selected!==null&&<div className="selection-tools"><div><b>Item selected</b><small>Tap an empty floor tile to move it.</small></div><button onClick={remove} title="Remove selected item"><Trash2 size={17}/></button></div>}
    <div className="coming-soon"><ChefHat size={19}/><div><b>Restaurant progress</b><p>Serve guests to earn restaurant coins and level up. Sign in with Discord to sync your restaurant. Friend hiring and bCash checkout remain locked until their secure integrations are ready.</p></div></div>
   </aside>
  </section>
  <footer><span>RESTAURANT CITY <i>·</i> PLAYABLE FOUNDATION</span><span><Wallet size={14}/> {cloudSaveEnabled?"Barracks cloud save · ":"Local save · "}{cloudSaveEnabled?"Synced to your account":"This browser only"} · Game coins only · No bCash earning</span></footer>
 </main>;
}
